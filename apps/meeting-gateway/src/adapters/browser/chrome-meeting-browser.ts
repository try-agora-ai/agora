import { JoinError, join } from "@vibeconferencing/calls";
import { playwrightHost } from "@vibeconferencing/calls/hosts/playwright";
import type { BrowserContext, Page } from "playwright-core";
import type { Pcm } from "../../ports/audio.ts";
import { type Meeting, type MeetingBrowser, MeetingJoinError } from "../../ports/meeting-browser.ts";
import { PAGE_SAMPLE_RATE, startPageAudio } from "./page-audio.ts";
import { pcmFromBase64, pcmToBase64 } from "./pcm.ts";

/**
 * Beyond the wait for the host: the time to open the page and ask to join. Generous on purpose: the gateway itself
 * holds the host to `lobbyMs` from the moment the guest is at the door; this only bounds a join that hangs.
 */
const JOIN_MARGIN_MS = 5 * 60_000;
/** The others' audio comes out of the page in pieces of this many samples (about 43 ms at 48 kHz). */
const CHUNK_SAMPLES = 2048;
/** An agent's voice goes into the page in pieces of at least this long, so the page is not called 100 times a second. */
const PLAY_BATCH_MS = 60;

/**
 * The library's refusals: the host said no or never let the guest in, the meeting needs a signed-in account, an admin
 * blocks guests, or the platform took the guest for a bot. ADR-0144: none is worked around, every one is a denial.
 */
const DENIALS = new Set(["lobby-timeout", "denied", "auth-required", "blocked-by-admin", "bot-check"]);

/**
 * #1243 (ADR-0144): the meeting in a Google Chrome of its own, with a window under Xvfb (the Meet refuses a headless
 * browser), through our vendored copy of `@vibeconferencing/calls` (MIT) over `playwright-core` (Apache 2.0). The
 * guest asks to join under its visible name and waits for the host; no proxy, no CAPTCHA solving, no disguise: our
 * copy of the library keeps Chrome's automation flag on (VENDORED.md), and a platform that refuses an automated guest
 * for it is a denial.
 */
export function createChromeMeetingBrowser(options: { executablePath?: string; noSandbox: boolean }): MeetingBrowser {
  return {
    async join({ url, name, profileDir, lobbyMs, signal, listener }): Promise<Meeting> {
      const host = await playwrightHost({
        userDataDir: profileDir,
        ...(options.executablePath !== undefined && { executablePath: options.executablePath }),
        args: [
          "--lang=en-US",
          // Nothing of the meeting is played on the machine: it goes only to the call's room.
          "--mute-audio",
          "--use-fake-device-for-media-stream",
          "--disable-dev-shm-usage",
          "--no-first-run",
          "--no-default-browser-check",
          ...(options.noSandbox ? ["--no-sandbox"] : []),
        ],
      });
      const context = contextOf(host);
      const closeHost = () => host.close().catch(() => undefined);
      try {
        await context.exposeBinding("__agoraGatewayHeard", (_source, pcm: string, sampleRate: number) => {
          listener.audio(pcmFromBase64(pcm, sampleRate));
        });
        const call = await join(url, {
          host,
          name,
          identity: "guest",
          signal,
          timeoutMs: lobbyMs + JOIN_MARGIN_MS,
          onState: (state) => {
            if (state === "lobby") listener.lobby();
          },
        }).catch((error: unknown) => {
          if (signal.aborted) throw new MeetingJoinError("failed", "aborted");
          if (error instanceof JoinError) {
            throw new MeetingJoinError(DENIALS.has(error.code) ? "denied" : "failed", error.code);
          }
          throw error;
        });
        const ended = Promise.withResolvers<void>();
        call.on("state", (state) => {
          if (state === "left" || state === "removed" || state === "error") ended.resolve();
        });
        call.on("participants", (people) =>
          listener.participants(people.map((one) => ({ name: one.name, self: one.isSelf }))),
        );
        call.on("speaking", (change) => listener.speaking({ name: change.name, speaking: change.speaking }));
        call.on("chat", (message) => listener.chat(message.text));
        if (call.capabilities.camera) await call.camera.setOn(false);
        await call.mic.setMuted(false);
        const page = context.pages()[0];
        if (page === undefined || page.isClosed()) throw new MeetingJoinError("failed", "page-closed");
        await page.evaluate(startPageAudio, { sampleRate: PAGE_SAMPLE_RATE, chunkSamples: CHUNK_SAMPLES });
        const voices = batchedVoices(page);
        let left = false;
        return {
          play: voices.play,
          sendChat: (text) => call.chat.send(text),
          ended: ended.promise,
          async leave() {
            if (left) return;
            left = true;
            voices.stop();
            await page.evaluate(() => window.__agoraGateway?.stop()).catch(() => undefined);
            await call.leave().catch(() => undefined);
            await closeHost();
          },
        };
      } catch (error) {
        await closeHost();
        throw error;
      }
    },
  };
}

/** The host the library opened is Playwright's persistent context; its type keeps it opaque. */
function contextOf(host: object): BrowserContext {
  if (!("context" in host) || !isContext(host.context)) throw new MeetingJoinError("failed", "no-browser");
  return host.context;
}

function isContext(value: unknown): value is BrowserContext {
  return typeof value === "object" && value !== null && "exposeBinding" in value && "pages" in value;
}

/** Each agent's voice gathered into pieces of `PLAY_BATCH_MS`, handed to the page in order. */
function batchedVoices(page: Page) {
  const pending = new Map<string, { parts: Int16Array[]; samples: number; sampleRate: number }>();
  let queue = Promise.resolve();
  const flush = (source: string) => {
    const batch = pending.get(source);
    if (batch === undefined || batch.samples === 0) return;
    pending.delete(source);
    const samples = new Int16Array(batch.samples);
    let offset = 0;
    for (const part of batch.parts) {
      samples.set(part, offset);
      offset += part.length;
    }
    const pcm = pcmToBase64({ samples, sampleRate: batch.sampleRate });
    queue = queue
      .then(() =>
        page.evaluate(([who, audio, rate]) => window.__agoraGateway?.play(who, audio, rate), [
          source,
          pcm,
          batch.sampleRate,
        ] as const),
      )
      .catch(() => undefined);
  };
  const timer = setInterval(() => {
    for (const source of [...pending.keys()]) flush(source);
  }, PLAY_BATCH_MS);
  return {
    play(source: string, audio: Pcm) {
      const batch = pending.get(source) ?? { parts: [], samples: 0, sampleRate: audio.sampleRate };
      batch.parts.push(audio.samples);
      batch.samples += audio.samples.length;
      pending.set(source, batch);
    },
    stop() {
      clearInterval(timer);
      pending.clear();
    },
  };
}
