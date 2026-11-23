import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join as pathJoin } from "node:path";
import { join } from "@vibeconferencing/calls";
import { playwrightHost } from "@vibeconferencing/calls/hosts/playwright";
import { MEET } from "@vibeconferencing/calls/providers/meet-selectors";

export async function prepareProfile({ profileDir }, signal) {
  // Start normal Chrome for the manual account sign-in. The meeting runner
  // uses the same data directory only after the user closes that browser.
  const executable = "Google Chrome.app/Contents/MacOS/Google Chrome";
  const candidates = ["/Applications", pathJoin(homedir(), "Applications")].map((dir) => pathJoin(dir, executable));
  const installed = await Promise.all(
    candidates.map((path) =>
      access(path).then(
        () => path,
        () => null,
      ),
    ),
  );
  const chrome = installed.find(Boolean);
  if (!chrome) throw new Error("Instale o Google Chrome para preparar o perfil.");
  const chromeProcess = spawn(
    chrome,
    [`--user-data-dir=${profileDir}`, "--no-first-run", "--no-default-browser-check", "https://meet.google.com/"],
    { signal, stdio: "ignore" },
  );
  await new Promise((resolve, reject) => {
    chromeProcess.once("error", reject);
    chromeProcess.once("exit", (code) => {
      if (code === 0 || signal?.aborted) resolve();
      else reject(new Error("O Chrome encerrou antes de preparar o perfil."));
    });
  });
}

export async function openMeeting(config, { signal, report }) {
  const host = await playwrightHost({
    userDataDir: config.profileDir,
    // Spike #1229: Chromium is tried through its path; Google Chrome stays the default channel.
    ...(config.browserExecutable ? { executablePath: config.browserExecutable } : {}),
    args: [
      "--lang=en-US",
      "--mute-audio", // Keep the bot from playing the room through the Mac.
      "--use-fake-device-for-media-stream", // Keep native fallback off physical devices.
      ...(config.server ? ["--disable-dev-shm-usage", "--no-first-run", "--no-default-browser-check"] : []),
      ...(config.noSandbox ? ["--no-sandbox"] : []),
    ],
  });
  let call;
  try {
    // Spike #1229: remember every peer connection so its selected ICE path (UDP, TCP or TURN) can be read.
    // The library hook keeps the native prototype, so patching it covers Meet's peers and the voice peer.
    await host.context.addInitScript(() => {
      const peers = new Set();
      window.__spikePeers = peers;
      const original = RTCPeerConnection.prototype.setRemoteDescription;
      RTCPeerConnection.prototype.setRemoteDescription = function (...args) {
        peers.add(this);
        return original.apply(this, args);
      };
    });
    // Spike #1229: with AGORA_SPIKE_SHOTS, a page screenshot every 5 s until the bot is admitted, to see the lobby,
    // a refusal or a changed page. Never after admission, so nobody in the meeting is captured.
    let admitted = false;
    const shoot = () => {
      const page = host.context.pages()[0];
      if (!config.shotsDir || admitted || !page || page.isClosed()) return Promise.resolve();
      return page.screenshot({ path: `${config.shotsDir}/before-admission.png` }).catch(() => {});
    };
    const shots = config.shotsDir ? setInterval(() => void shoot(), 5000) : undefined;
    try {
      call = await join(config.meetUrl, {
        host,
        name: config.name,
        identity: config.identity,
        signal,
        onState: (state) => {
          if (state === "in-call") admitted = true;
          report({ type: "meet", state });
        },
      });
    } catch (error) {
      await shoot();
      throw error;
    } finally {
      clearInterval(shots);
    }
    const page = host.context.pages()[0];
    if (!page || page.isClosed()) throw new Error("A página do Meet foi fechada.");
    const active = new URL(page.url());
    const expected = new URL(config.meetUrl);
    if (active.origin !== expected.origin || active.pathname.replace(/\/$/, "") !== expected.pathname) {
      throw new Error("O navegador não está na sala do Meet solicitada.");
    }
    if (call.capabilities.camera) await call.camera.setOn(false);
    // On the server the window lives in Xvfb; minimizing it would only let Chrome throttle the page timers.
    if (!config.showBrowser && !config.server) {
      const session = await host.context.newCDPSession(page);
      try {
        const { windowId } = await session.send("Browser.getWindowForTarget");
        await session.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
      } finally {
        await session.detach();
      }
    }
    return {
      page,
      call,
      verifyMic: () =>
        page.waitForFunction(
          ({ button, mutedAttr }) => {
            const mic = document.querySelector(button);
            return mic?.getAttribute(mutedAttr) === "false";
          },
          { button: MEET.mic.button, mutedAttr: MEET.mic.mutedAttr },
          { timeout: 5000 },
        ),
      async close() {
        await host.close().catch(() => {});
      },
    };
  } catch (error) {
    await host.close().catch(() => {});
    throw error;
  }
}
