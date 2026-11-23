// This function is serialized by Playwright and runs in the Meet page.
export async function prepareVoicePage({ transcribe, textBrain, roster, expectedParticipants = 1 }) {
  const media = window.__vibeconfMedia;
  const Peer = window.__vibeconfNativeRTCPeerConnection;
  if (!media || !Peer) throw new Error("As trilhas do Meet ainda não estão disponíveis.");
  if (window.__agoraMeetVoice) throw new Error("Esta página já está conectada à voz.");

  const mic = media.currentMic();
  if (!mic) throw new Error("O Meet ainda não abriu o microfone virtual.");
  const context = mic.audioCtx;
  await context.resume();

  const input = context.createMediaStreamDestination();
  const inputTrack = input.stream.getAudioTracks()[0];
  inputTrack.enabled = false;
  const output = context.createGain();
  output.gain.value = 0;
  output.connect(mic.destination);

  // Leave the Meet track hook out of this second connection. Otherwise the
  // model's own voice would be captured and sent back to it as room audio.
  const peer = new Peer();
  window.__spikeVoicePeer = peer;
  peer.addTrack(inputTrack, input.stream);

  // Spike #1229: bot-side audible latency. One meter on the room mix and one on the voice that goes to the
  // virtual microphone; a ScriptProcessor runs on the audio clock, so page timer throttling does not skew it.
  // Only levels and times are kept, never samples.
  const SPEECH_LEVEL = 0.01;
  const SILENCE_BEFORE_ONSET_MS = 400;
  let lastRoomSpeech;
  let lastVoiceSample;
  function meter(onLevel) {
    // Without a ScriptProcessor (a fake context) there is no meter and nothing is measured.
    if (typeof context.createScriptProcessor !== "function") return null;
    const node = context.createScriptProcessor(1024, 1, 1);
    const silent = context.createGain();
    silent.gain.value = 0;
    node.connect(silent);
    silent.connect(context.destination);
    node.onaudioprocess = ({ inputBuffer }) => {
      const data = inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      onLevel(Math.sqrt(sum / data.length), performance.now());
    };
    return node;
  }
  const roomMeter = meter((level, now) => {
    if (enabled && level > SPEECH_LEVEL) lastRoomSpeech = now;
  });
  const voiceMeter = meter((level, now) => {
    if (!enabled || level <= SPEECH_LEVEL) return;
    const onset = lastVoiceSample === undefined || now - lastVoiceSample > SILENCE_BEFORE_ONSET_MS;
    lastVoiceSample = now;
    if (onset && lastRoomSpeech !== undefined) {
      record("audible-latency", { ms: Math.round(now - lastRoomSpeech), stage: voiceStage ?? "direct" });
    }
  });
  const channel = peer.createDataChannel("oai-events");
  const sources = new Map();
  const events = [];
  let outputSource;
  let sink;
  let endOfTurn;
  let armed = false;
  let enabled = false;
  let lastCount;
  let producing = false;
  let playing = false;
  let voiceResponseId;
  let voiceTurn;
  let voiceStage;
  let activeTurn;
  let transcribedTurn;
  let acknowledgedTurn;
  let acknowledgement;
  let acknowledgementCount = 0;
  let spokeTurn;
  let closed = false;

  function record(type, data = {}) {
    events.push({ type, ...data });
    if (events.length > 100) events.shift();
  }

  function updateInputTracks() {
    const tracks = new Map();
    for (const participant of media.remoteAudio().participants.values()) {
      // The browser adapter also has a legacy, clip-based STT recorder.
      // This session consumes the WebRTC tracks directly.
      participant.enableSTT = false;
      const { track } = participant;
      if (track.kind === "audio" && track.readyState === "live") tracks.set(track.id, track);
    }
    for (const [id, source] of sources) {
      if (!tracks.has(id)) {
        source.disconnect();
        sources.delete(id);
      }
    }
    for (const [id, track] of tracks) {
      if (sources.has(id)) continue;
      const source = context.createMediaStreamSource(new MediaStream([track]));
      source.connect(input);
      if (roomMeter) source.connect(roomMeter);
      sources.set(id, source);
    }
  }

  function refreshAudio() {
    const tiles = [...(document.querySelector(roster.region)?.querySelectorAll(roster.tile) ?? [])].filter((tile) =>
      tile.getAttribute(roster.idAttr),
    );
    const selfCount = tiles.filter((tile) => /\((You|Você)\)/i.test(tile.textContent)).length;
    const count = selfCount === 1 ? tiles.length - 1 : null;
    if (count !== lastCount) {
      lastCount = count;
      record("participants", { count, expected: expectedParticipants });
    }
    setAudio(armed && count === expectedParticipants);
    updateInputTracks();
  }

  function setAudio(value) {
    if (enabled === value) return;
    enabled = value;
    inputTrack.enabled = value;
    output.gain.value = value ? 1 : 0;
    if (value) return;
    endOfTurn = undefined;
    activeTurn = undefined;
    finishAcknowledgement();
    media.setOwnVoice(false);
    if (channel.readyState === "open") {
      channel.send(JSON.stringify({ type: "input_audio_buffer.clear" }));
      cancelOutput();
    }
  }

  function cancelOutput() {
    if (producing) {
      channel.send(JSON.stringify({ type: "response.cancel", response_id: voiceResponseId }));
      producing = false;
    }
    if (playing) channel.send(JSON.stringify({ type: "output_audio_buffer.clear" }));
  }

  function requestSpeech(turn, stage, text) {
    channel.send(
      JSON.stringify({
        type: "response.create",
        response: {
          conversation: "none",
          metadata: { turn, stage },
          output_modalities: ["audio"],
          instructions: "Leia o texto fornecido em português do Brasil. Preserve as palavras. Comece imediatamente.",
          input: [{ type: "message", role: "user", content: [{ type: "input_text", text }] }],
        },
      }),
    );
  }

  function finishAcknowledgement() {
    if (!acknowledgement) return;
    const pending = acknowledgement;
    acknowledgement = undefined;
    clearTimeout(pending.timer);
    pending.resolve();
  }

  function acknowledgementFor(text) {
    const normalized = text
      .toLowerCase()
      .replace(/[.!?…,]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const brief = normalized
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .replace(/^(?:oi|ola|alo|e ai) /, "");
    const isGreeting =
      /^(oi|ola|alo|e ai|bom dia|boa tarde|boa noite|tudo bem|obrigad[oa]|valeu|ok|ta bom|certo)$/.test(brief);
    const audioCheck =
      /^(?:voce )?(?:(?:ta|esta) (?:me )?(?:ouvindo|falando|escutando)|(?:consegue )?me (?:ouve|ouvir|escuta|escutar)|teste(?: de audio)?)(?: ai| agora)?$/.test(
        brief,
      );
    if (isGreeting || audioCheck) return undefined;

    const byTopic = [
      [
        /\b(?:calcul\w*|conta|vezes|divid\w*|por cento)\b|\bquanto (?:é|dá) /,
        ["Vou fazer a conta.", "Vou conferir os números.", "Deixa eu calcular."],
      ],
      [
        /\b(?:compar\w*|alternativas|diferenças?|opç(?:ão|ões)|qual (?:é|seria) melhor)\b/,
        ["Deixa eu comparar.", "Vou pesar as opções.", "Vou ver as diferenças."],
      ],
      [
        /\b(?:lembra\w*|retom\w*|mencion\w*|falamos|disse antes)\b/,
        ["Deixa eu retomar isso.", "Vou conferir o contexto.", "Deixa eu ver o que falamos."],
      ],
    ];
    const phrases = byTopic.find(([pattern]) => pattern.test(normalized))?.[1] ?? [
      "Deixa eu pensar.",
      "Deixa eu ver isso.",
      "Um instante.",
    ];
    return phrases[acknowledgementCount++ % phrases.length];
  }

  function startAcknowledgement(turn, text) {
    acknowledgedTurn = turn;
    const phrase = acknowledgementFor(text);
    if (!phrase || channel.readyState !== "open") return;
    let resolve;
    const done = new Promise((complete) => {
      resolve = complete;
    });
    const timer = setTimeout(() => {
      if (voiceTurn === turn && voiceStage === "acknowledgement" && channel.readyState === "open") cancelOutput();
      finishAcknowledgement();
    }, 4000);
    acknowledgement = { turn, done, resolve, timer, started: false };
    requestSpeech(turn, "acknowledgement", phrase);
  }

  function isAcknowledgementResponse(id) {
    return acknowledgement?.turn === voiceTurn && voiceStage === "acknowledgement" && voiceResponseId === id;
  }

  peer.addEventListener("track", ({ track, streams }) => {
    if (closed || track.kind !== "audio") return;
    const stream = streams[0] || new MediaStream([track]);
    outputSource?.disconnect();
    sink?.pause();
    if (sink) sink.srcObject = null;
    outputSource = context.createMediaStreamSource(stream);
    outputSource.connect(output);
    if (voiceMeter) outputSource.connect(voiceMeter);

    // Chromium needs a consumer for the remote track. Keep the element muted
    // so only the virtual microphone receives the model's output.
    sink = new Audio();
    sink.muted = true;
    sink.srcObject = stream;
    sink.play().catch(() => record("playback-error"));
  });

  channel.addEventListener("message", ({ data }) => {
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    // Spike #1229: every response is billed, failed and cancelled ones included.
    if (event?.type === "response.done" && event.response?.usage) {
      record("usage", { source: "realtime", usage: event.response.usage });
    }
    if (event?.type === "error" || event?.response?.status === "failed") {
      if (event.type === "response.done" && (!textBrain || event.response?.id === voiceResponseId)) {
        producing = false;
        if (isAcknowledgementResponse(event.response?.id)) finishAcknowledgement();
      }
      record("api-error", {
        code: String(event.error?.code || event.response?.status_details?.error?.code || "unknown").slice(0, 80),
      });
      return;
    }
    switch (event?.type) {
      case "input_audio_buffer.speech_started":
        if (textBrain && enabled) {
          activeTurn = event.item_id;
          endOfTurn = undefined;
          finishAcknowledgement();
          record("speech-started");
          if (channel.readyState === "open") cancelOutput();
        }
        break;
      case "input_audio_buffer.speech_stopped":
        endOfTurn = enabled ? performance.now() : undefined;
        break;
      case "response.created": {
        if (textBrain) {
          const { id, metadata } = event.response;
          const expected = metadata?.stage === "acknowledgement" ? acknowledgement?.turn : spokeTurn;
          if (!enabled || !metadata?.turn || metadata.turn !== activeTurn || metadata.turn !== expected) {
            channel.send(JSON.stringify({ type: "response.cancel", response_id: id }));
            break;
          }
          voiceResponseId = id;
          voiceTurn = metadata.turn;
          voiceStage = metadata.stage;
        }
        producing = true;
        break;
      }
      case "response.done":
        if (!textBrain || event.response?.id === voiceResponseId) {
          producing = false;
          if (event.response?.status !== "completed" && isAcknowledgementResponse(event.response?.id)) {
            cancelOutput();
            finishAcknowledgement();
          }
        }
        break;
      case "output_audio_buffer.started":
        if (
          textBrain &&
          event.response_id &&
          (event.response_id !== voiceResponseId ||
            voiceTurn !== activeTurn ||
            (voiceStage === "acknowledgement" && !isAcknowledgementResponse(event.response_id)))
        ) {
          channel.send(JSON.stringify({ type: "output_audio_buffer.clear" }));
          break;
        }
        playing = true;
        if (isAcknowledgementResponse(event.response_id)) acknowledgement.started = true;
        media.setOwnVoice(enabled);
        if (enabled && endOfTurn !== undefined) {
          const type = voiceStage === "acknowledgement" ? "acknowledgement" : "response";
          record(type, { ms: Math.round(performance.now() - endOfTurn) });
          if (type === "response") endOfTurn = undefined;
        }
        break;
      case "output_audio_buffer.cleared":
      case "output_audio_buffer.stopped":
        if (textBrain && event.response_id && event.response_id !== voiceResponseId) break;
        if (event.type === "output_audio_buffer.cleared" && enabled && playing) record("interruption");
        playing = false;
        media.setOwnVoice(false);
        if (isAcknowledgementResponse(event.response_id)) finishAcknowledgement();
        break;
      case "conversation.item.input_audio_transcription.completed":
        if (event.usage) record("usage", { source: "transcription", usage: event.usage });
        if (enabled && (transcribe || textBrain) && typeof event.transcript === "string") {
          const text = event.transcript.trim().slice(0, 3000);
          if (text && (!textBrain || (activeTurn && event.item_id === activeTurn && activeTurn !== transcribedTurn))) {
            if (textBrain) transcribedTurn = activeTurn;
            record("transcript", { text, id: event.item_id });
          }
        }
        break;
      case "conversation.item.input_audio_transcription.failed":
        if (transcribe || textBrain) record("transcription-error");
        break;
    }
  });

  const refresh = setInterval(refreshAudio, 150);
  const relay = {
    acceptAnswer: (sdp) => peer.setRemoteDescription({ type: "answer", sdp }),
    setEnabled(value) {
      armed = value;
      refreshAudio();
    },
    acknowledge(id, text) {
      if (
        !textBrain ||
        closed ||
        !enabled ||
        !id ||
        id !== activeTurn ||
        id !== transcribedTurn ||
        id === acknowledgedTurn ||
        id === spokeTurn
      )
        return;
      startAcknowledgement(id, text);
    },
    async speak(id, text) {
      if (acknowledgement?.turn === id) {
        if (acknowledgement.started) {
          await acknowledgement.done;
        } else {
          if (voiceTurn === id && voiceStage === "acknowledgement" && channel.readyState === "open") cancelOutput();
          finishAcknowledgement();
        }
      }
      if (
        !textBrain ||
        closed ||
        !enabled ||
        !activeTurn ||
        id !== activeTurn ||
        id === spokeTurn ||
        channel.readyState !== "open"
      ) {
        return false;
      }
      requestSpeech(id, "answer", text);
      spokeTurn = id;
      return true;
    },
    drain() {
      return {
        connection: peer.connectionState,
        channel: channel.readyState,
        audio: !!outputSource,
        events: events.splice(0),
      };
    },
    close() {
      if (closed) return;
      closed = true;
      finishAcknowledgement();
      clearInterval(refresh);
      inputTrack.stop();
      for (const source of sources.values()) source.disconnect();
      outputSource?.disconnect();
      output.disconnect();
      roomMeter?.disconnect();
      voiceMeter?.disconnect();
      delete window.__spikeVoicePeer;
      sink?.pause();
      if (sink) sink.srcObject = null;
      channel.close();
      peer.close();
      media.setOwnVoice(false);
      delete window.__agoraMeetVoice;
    },
  };
  window.__agoraMeetVoice = relay;
  try {
    refreshAudio();
    await peer.setLocalDescription(await peer.createOffer());
    return peer.localDescription.sdp;
  } catch (error) {
    relay.close();
    throw error;
  }
}
