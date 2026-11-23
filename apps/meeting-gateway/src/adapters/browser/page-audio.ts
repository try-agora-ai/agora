// #1243 (ADR-0144): the audio bridge inside the meeting's page. Playwright serializes `startPageAudio` and runs it in
// the page, so nothing outside the function is reachable from it. It reads the others' tracks through the vendored
// library's media core (`window.__vibeconfMedia`, which hooks the page's WebRTC) and plays the agents into the
// library's virtual microphone. No word of the meeting is kept here: the audio goes to the gateway and is gone.

/** The pieces of the vendored media core the bridge uses. */
type VibeconfMedia = {
  remoteAudio(): { participants: Map<string, { track: MediaStreamTrack; enableSTT: boolean }> };
  currentMic(): { audioCtx: AudioContext; destination: MediaStreamAudioDestinationNode } | null | undefined;
};

declare global {
  interface Window {
    __vibeconfMedia?: VibeconfMedia;
    /** Exposed by the gateway: a piece of the others' audio, 16-bit mono PCM in base64, at `sampleRate`. */
    __agoraGatewayHeard?: (pcm: string, sampleRate: number) => void;
    __agoraGateway?: { play(source: string, pcm: string, sampleRate: number): void; stop(): void };
  }
}

/** The rate everything is carried at, the call's room's own: the page's audio graph resamples to it. */
export const PAGE_SAMPLE_RATE = 48_000;

export function startPageAudio(options: { sampleRate: number; chunkSamples: number }): void {
  const media = window.__vibeconfMedia;
  const heard = window.__agoraGatewayHeard;
  if (media === undefined || heard === undefined) throw new Error("The meeting's audio is not reachable");
  const mic = media.currentMic();
  if (mic === null || mic === undefined) throw new Error("The virtual microphone is not open");
  if (window.__agoraGateway !== undefined) throw new Error("The page already carries the audio");

  // The others, mixed, in a graph of our own at the room's rate. A processor runs only while connected; its output is
  // silence, and the browser runs muted anyway.
  const capture = new AudioContext({ sampleRate: options.sampleRate });
  void capture.resume();
  const mix = capture.createGain();
  const processor = capture.createScriptProcessor(options.chunkSamples, 1, 1);
  mix.connect(processor);
  processor.connect(capture.destination);
  const sources = new Map<string, MediaStreamAudioSourceNode>();
  const refresh = () => {
    const live = new Map<string, MediaStreamTrack>();
    for (const participant of media.remoteAudio().participants.values()) {
      // The library's own clip recorder stays off: the gateway reads the tracks itself.
      participant.enableSTT = false;
      const track = participant.track;
      if (track.kind === "audio" && track.readyState === "live") live.set(track.id, track);
    }
    for (const [id, node] of sources) {
      if (live.has(id)) continue;
      node.disconnect();
      sources.delete(id);
    }
    for (const [id, track] of live) {
      if (sources.has(id)) continue;
      const node = capture.createMediaStreamSource(new MediaStream([track]));
      node.connect(mix);
      sources.set(id, node);
    }
  };
  refresh();
  const timer = setInterval(refresh, 250);
  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    let binary = "";
    for (const value of input) {
      const clamped = Math.max(-1, Math.min(1, value));
      const sample = Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff) & 0xffff;
      binary += String.fromCharCode(sample & 0xff, sample >> 8);
    }
    heard(btoa(binary), capture.sampleRate);
  };

  // The agents: each source played into the virtual microphone right after its previous piece; two sources overlap
  // and the graph mixes them.
  const output = mic.audioCtx;
  void output.resume();
  const next = new Map<string, number>();
  window.__agoraGateway = {
    play(source, pcm, sampleRate) {
      const binary = atob(pcm);
      const count = Math.floor(binary.length / 2);
      if (count === 0) return;
      const buffer = output.createBuffer(1, count, sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < count; i += 1) {
        const value = binary.charCodeAt(2 * i) | (binary.charCodeAt(2 * i + 1) << 8);
        data[i] = (value >= 0x8000 ? value - 0x10000 : value) / 0x8000;
      }
      const node = output.createBufferSource();
      node.buffer = buffer;
      node.connect(mic.destination);
      // A source that fell behind starts again a little ahead, instead of rushing its backlog.
      const at = Math.max(output.currentTime + 0.05, next.get(source) ?? 0);
      node.start(at);
      next.set(source, at + buffer.duration);
    },
    stop() {
      clearInterval(timer);
      processor.onaudioprocess = null;
      for (const node of sources.values()) node.disconnect();
      sources.clear();
      void capture.close();
      delete window.__agoraGateway;
    },
  };
}
