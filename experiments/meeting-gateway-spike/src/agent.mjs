import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { openMeeting } from "./meet.mjs";
import { voiceSession } from "./openai.mjs";
import { collectPeerStats, selectedPath } from "./spike-metrics.mjs";
import { answerWithText, createTextBrain } from "./text-brain.mjs";
import { connectVoice } from "./voice.mjs";

const TRANSPORT_EVERY_MS = 15_000;

// Spike #1229: which path each WebRTC peer took (UDP, TCP or TURN), from the page stats.
async function reportTransport(page, report) {
  const peers = await page.evaluate(collectPeerStats).catch(() => []);
  for (const { peer, connection, reports } of peers) {
    report({ type: "transport", peer, connection, path: selectedPath(reports) });
  }
}

export async function runAgent(
  config,
  {
    signal,
    report = () => {},
    open = openMeeting,
    connect = connectVoice,
    answer = answerWithText,
    pause = delay,
  } = {},
) {
  const context = config.contextPath ? await readFile(config.contextPath, "utf8") : "";
  const session = voiceSession({ ...config, context });
  const meeting = await open(config, { signal, report });
  const { call, page } = meeting;
  const deadline = AbortSignal.timeout(40_000);
  const opening = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const interruptOpening = () => {
    void meeting.close().catch(() => {});
  };
  opening.addEventListener("abort", interruptOpening, { once: true });
  let bridge;
  const textBrain = config.textBrain
    ? createTextBrain({
        config: { ...config, context },
        answer,
        report,
        acknowledge: (id, text) => bridge.acknowledge(id, text),
        speak: (id, text) => bridge.speak(id, text),
      })
    : null;
  let ready = false;
  let enabled = false;
  let disconnectedAt;
  let transportAt = 0;
  try {
    opening.throwIfAborted();
    await call.mic.setMuted(false);
    await meeting.verifyMic?.();
    bridge = await connect(page, config, session, opening);
    const readyBy = Date.now() + 15_000;
    while (!signal?.aborted && call.state === "in-call") {
      const status = await bridge.read();
      if (!status || ["failed", "closed"].includes(status.connection) || status.channel === "closed") {
        throw new Error("A conexão de voz WebRTC foi encerrada.");
      }
      for (const event of status.events) {
        if (
          event.type === "speech-started" ||
          (event.type === "participants" && event.count !== (config.expectedParticipants ?? 1))
        ) {
          textBrain?.cancel();
        }
        if (event.type === "transcript") {
          if (textBrain) void textBrain.reply(event);
          if (textBrain && !config.transcribe) continue;
        }
        report(event);
      }

      const connected =
        status.connection === "connected" && status.channel === "open" && (status.audio || config.textBrain === true);
      if (!ready && !connected && Date.now() >= readyBy) {
        throw new Error("A conexão de voz WebRTC excedeu o tempo de abertura.");
      }
      if (ready && !connected) {
        disconnectedAt ??= Date.now();
        if (Date.now() - disconnectedAt > 8000) throw new Error("A conexão de voz WebRTC não se recuperou.");
      } else {
        disconnectedAt = undefined;
      }
      if (connected && !ready) {
        opening.removeEventListener("abort", interruptOpening);
        ready = true;
        report({ type: "voice-ready" });
      }
      if (Boolean(connected) !== enabled) {
        enabled = Boolean(connected);
        if (!enabled) textBrain?.cancel();
        await bridge.setEnabled(enabled);
      }
      if (ready && config.server && Date.now() - transportAt >= TRANSPORT_EVERY_MS) {
        transportAt = Date.now();
        await reportTransport(page, report);
      }
      await pause(textBrain ? 100 : 350, undefined, { signal });
    }
  } catch (error) {
    if (!signal?.aborted) {
      if (opening.aborted) throw new Error("A abertura da voz excedeu o tempo limite.");
      throw error;
    }
  } finally {
    textBrain?.cancel();
    opening.removeEventListener("abort", interruptOpening);
    try {
      await bridge?.close();
    } finally {
      await meeting.close();
    }
  }
}
