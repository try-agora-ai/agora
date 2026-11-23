import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { prepareVoicePage } from "../src/browser-audio.mjs";

for (const expectedParticipants of [1, 2])
  test(`the relay enforces an expected count of ${expectedParticipants} and closes cleanly`, async () => {
    const connections = [];
    const node = (name) => ({
      name,
      connect(target) {
        connections.push([this.name, target.name]);
        return target;
      },
      disconnect() {},
    });
    const remote = { id: "human", kind: "audio", readyState: "live" };
    const inputTrack = {
      enabled: true,
      stop() {
        this.stopped = true;
      },
    };
    const input = { ...node("upload"), stream: { getAudioTracks: () => [inputTrack] } };
    const mic = {
      destination: node("meet-mic"),
      audioCtx: {
        async resume() {},
        createMediaStreamDestination: () => input,
        createGain: () => ({ ...node("gain"), gain: { value: 1 } }),
        createMediaStreamSource: ({ tracks }) => node(tracks?.[0]?.id ?? "output"),
      },
    };
    const channel = new EventTarget();
    channel.readyState = "open";
    const sent = [];
    channel.send = (message) => sent.push(JSON.parse(message));
    channel.close = () => {
      channel.readyState = "closed";
    };
    let peer;
    class Peer extends EventTarget {
      constructor() {
        super();
        peer = this;
        this.connectionState = "connected";
      }
      addTrack(track) {
        this.upload = track;
      }
      createDataChannel() {
        return channel;
      }
      async createOffer() {
        return { type: "offer", sdp: "v=0" };
      }
      async setLocalDescription(offer) {
        this.localDescription = offer;
      }
      async setRemoteDescription(answer) {
        this.answer = answer;
      }
      close() {
        this.connectionState = "closed";
      }
    }
    const fakeWindow = {
      __vibeconfMedia: {
        currentMic: () => mic,
        remoteAudio: () => ({ participants: new Map([[remote.id, { track: remote }]]) }),
        setOwnVoice() {},
      },
      __vibeconfNativeRTCPeerConnection: Peer,
    };
    let now = 0;
    let refresh;
    const names = ["Agora (Você)", "Daniel"];
    if (expectedParticipants === 2) names.push("Outra pessoa");
    let rosterVisible = true;
    const globals = {
      window: fakeWindow,
      performance: { now: () => now },
      document: {
        querySelector: () =>
          rosterVisible
            ? {
                querySelectorAll: () =>
                  names.map((textContent, id) => ({ textContent, getAttribute: () => String(id) })),
              }
            : null,
      },
      MediaStream: class {
        constructor(tracks) {
          this.tracks = tracks;
        }
      },
      Audio: class {
        async play() {}
        pause() {}
      },
      setTimeout,
      clearTimeout,
      setInterval(fn) {
        refresh = fn;
        return 1;
      },
      clearInterval() {},
    };
    assert.equal(
      await vm.runInNewContext(
        `(${prepareVoicePage.toString()})({ textBrain: true, roster: {}, expectedParticipants: ${expectedParticipants} })`,
        globals,
      ),
      "v=0",
    );
    assert.equal(inputTrack.enabled, false);
    assert.deepEqual(connections, [
      ["gain", "meet-mic"],
      ["human", "upload"],
    ]);

    const relay = fakeWindow.__agoraMeetVoice;
    await relay.acceptAnswer("v=0");
    relay.setEnabled(true);
    assert.equal(inputTrack.enabled, true);
    const modelTrack = { id: "openai", kind: "audio" };
    peer.dispatchEvent(Object.assign(new Event("track"), { track: modelTrack, streams: [] }));
    assert.deepEqual(connections.at(-1), ["openai", "gain"]);

    function server(type, data = {}) {
      channel.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type, ...data }) }));
    }
    for (const start of [100, 1000]) {
      now = start;
      server("input_audio_buffer.speech_stopped");
      now += 150;
      server("output_audio_buffer.started");
      server("output_audio_buffer.stopped");
    }
    const latencies = Array.from(relay.drain().events)
      .filter((event) => event.type === "response")
      .map((event) => event.ms);
    assert.deepEqual(latencies, [150, 150]);
    assert.equal(peer.connectionState, "connected");
    server("input_audio_buffer.speech_started", { item_id: "turn-one" });
    server("input_audio_buffer.speech_stopped", { item_id: "turn-one" });
    server("conversation.item.input_audio_transcription.completed", { item_id: "turn-one", transcript: "Abacaxi?" });
    assert.equal(relay.drain().events.find((event) => event.type === "transcript")?.text, "Abacaxi?");
    assert.equal(await relay.speak("old-turn", "Não deve falar."), false);
    assert.equal(sent.length, 0);
    relay.acknowledge("turn-one", "Abacaxi?");
    assert.equal(sent.at(-1)?.response?.input[0].content[0].text, "Deixa eu pensar.");
    assert.equal(sent.at(-1).response.metadata.stage, "acknowledgement");
    server("response.created", {
      response: { id: "ack-one", metadata: { turn: "turn-one", stage: "acknowledgement" } },
    });
    now += 100;
    server("output_audio_buffer.started", { response_id: "ack-one" });
    assert.equal(relay.drain().events.find((event) => event.type === "acknowledgement")?.ms, 100);
    const queuedReply = relay.speak("turn-one", "É abacaxi.");
    assert.equal(sent.at(-1).response.metadata.stage, "acknowledgement");
    server("response.done", { response: { id: "ack-one", status: "completed" } });
    server("output_audio_buffer.stopped", { response_id: "ack-one" });
    assert.equal(await queuedReply, true);
    assert.equal(sent.at(-1).type, "response.create");
    assert.equal(sent.at(-1).response.conversation, "none");
    assert.equal(sent.at(-1).response.input[0].content[0].text, "É abacaxi.");
    assert.equal(await relay.speak("turn-one", "Duplicada."), false);
    server("input_audio_buffer.speech_started", { item_id: "turn-two" });
    server("response.created", { response: { id: "reply-one", metadata: { turn: "turn-one", stage: "answer" } } });
    assert.equal(sent.at(-1).type, "response.cancel");
    assert.equal(sent.at(-1).response_id, "reply-one");
    server("conversation.item.input_audio_transcription.completed", {
      item_id: "turn-two",
      transcript: "Quanto é 9 vezes 7?",
    });
    relay.acknowledge("turn-two", "Quanto é 9 vezes 7?");
    const mathCue = sent.at(-1).response.input[0].content[0].text;
    assert.match(mathCue, /conta|calcul|números/i);
    server("response.created", {
      response: { id: "ack-two", metadata: { turn: "turn-two", stage: "acknowledgement" } },
    });
    server("output_audio_buffer.started", { response_id: "ack-two" });
    const interrupted = relay.speak("turn-two", "É abacaxi.");
    server("input_audio_buffer.speech_started", { item_id: "turn-three" });
    assert.equal(await interrupted, false);
    server("output_audio_buffer.cleared", { response_id: "ack-two" });
    server("conversation.item.input_audio_transcription.completed", {
      item_id: "turn-three",
      transcript: "Quanto dá dez dividido por dois?",
    });
    relay.acknowledge("turn-three", "Quanto dá dez dividido por dois?");
    const nextMathCue = sent.at(-1).response.input[0].content[0].text;
    assert.match(nextMathCue, /conta|calcul|números/i);
    assert.notEqual(nextMathCue, mathCue);
    server("response.created", {
      response: { id: "ack-three", metadata: { turn: "turn-three", stage: "acknowledgement" } },
    });
    assert.equal(await relay.speak("turn-three", "Cinco."), true);
    assert.equal(sent.at(-2).type, "response.cancel");
    assert.equal(sent.at(-2).response_id, "ack-three");
    assert.equal(sent.at(-1).response.metadata.stage, "answer");
    server("input_audio_buffer.speech_started", { item_id: "greeting" });
    const sentBeforeGreeting = sent.length;
    server("conversation.item.input_audio_transcription.completed", {
      item_id: "greeting",
      transcript: "Oi, tá falando?",
    });
    relay.acknowledge("greeting", "Oi, tá falando?");
    assert.equal(sent.length, sentBeforeGreeting);
    assert.equal(await relay.speak("greeting", "Oi!"), true);
    assert.equal(sent.at(-1).response.metadata.stage, "answer");
    names.push("Pessoa extra");
    refresh();
    assert.equal(inputTrack.enabled, false);
    assert.ok(sent.some((event) => event.type === "input_audio_buffer.clear"));
    names.pop();
    refresh();
    assert.equal(inputTrack.enabled, true);
    rosterVisible = false;
    refresh();
    assert.equal(inputTrack.enabled, false);
    relay.setEnabled(false);
    assert.equal(inputTrack.enabled, false);
    relay.close();
    assert.equal(inputTrack.stopped, true);
    assert.equal(peer.connectionState, "closed");
    assert.equal(fakeWindow.__agoraMeetVoice, undefined);
  });
