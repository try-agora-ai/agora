import { gzipSync } from "node:zlib";
import { browserProbe, fakeApi, message, PEER, ROOM_A, ROOM_B } from "./measure-web-fixtures.mjs";

const PROFILES = {
  mobile: { viewport: { width: 390, height: 844 }, rtt: 150, bandwidth: 1_600_000 / 8, cpu: 4 },
  desktop: { viewport: { width: 1440, height: 900 }, rtt: 40, bandwidth: 10_000_000 / 8, cpu: 1 },
};
const frame = (page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const clock = (page) => page.evaluate(() => performance.now());
const lastMessage = (page, seq = 500) =>
  page.getByTestId("message-text").filter({ hasText: new RegExp(`^Message ${seq}(?:$|[^0-9])`) });
const conversation = (page) => page.getByRole("log", { name: "Conversation" });

async function openPage(browser, url, profile, signedIn, rtt, signal, visit) {
  signal.throwIfAborted();
  // #686: the measurement server's certificate is its own, for 127.0.0.1, made for the run.
  const context = await browser.newContext({
    viewport: profile.viewport,
    serviceWorkers: "block",
    ignoreHTTPSErrors: true,
  });
  const abort = () => {
    void context.close();
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.setDefaultNavigationTimeout(30_000);
    const failures = [];
    page.on("pageerror", (error) => failures.push(error.message));
    const api = await fakeApi(page, rtt, signedIn);
    await page.addInitScript(browserProbe);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: rtt,
      downloadThroughput: profile.bandwidth,
      uploadThroughput: profile.bandwidth,
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: profile.cpu });
    await cdp.send("Performance.enable");
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const result = await visit(page, cdp, api);
    if (failures.length || api.errors.length) throw new Error(JSON.stringify({ failures, unscripted: api.errors }));
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
    await context.close();
  }
}

/** One sample of every line; with `protocol` ("h2" or "http/1.1"), the Room's scripts must have come over it (#686). */
export async function measureSample(browser, url, profileName, signal, protocol) {
  const profile = PROFILES[profileName];
  const values = {};
  const save = (label, value, goal, unit = "ms") => {
    values[label] = { value, goal, unit };
  };
  await openPage(browser, url, profile, false, profile.rtt, signal, async (page) => {
    await page.getByRole("heading", { name: "Welcome to Agora" }).waitFor();
    await page.locator("img").evaluateAll(async (images) => Promise.all(images.map((image) => image.decode())));
    await page.evaluate(() => document.fonts.ready);
    await frame(page);
    const vitals = await page.evaluate(() => ({ lcp: window.measure.lcp, cls: window.measure.cls }));
    if (!vitals.lcp) throw new Error("Missing entry LCP observation");
    save("LCP entry", vitals.lcp, profileName === "mobile" ? "<= 2500" : "reference");
    save("CLS entry", vitals.cls, "<= 0.05", "score");
    const scripts = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .filter((resource) => new URL(resource.name).pathname.endsWith(".js"))
        .map((resource) => ({
          url: resource.name,
          bytes: resource.decodedBodySize,
          encoded: resource.encodedBodySize,
        })),
    );
    if (!scripts.length || scripts.some((script) => !script.bytes)) throw new Error("Missing JS resource sizes");
    let gzipBytes = 0;
    for (const script of scripts)
      gzipBytes += gzipSync(await (await page.request.get(script.url)).body(), { level: 6 }).length;
    save("Entry JS gzip", gzipBytes, "<= 180000", "bytes");
    save(
      "Entry JS decoded",
      scripts.reduce((sum, script) => sum + script.bytes, 0),
      "reference",
      "bytes",
    );
    save(
      "Entry JS transferred body",
      scripts.reduce((sum, script) => sum + script.encoded, 0),
      "gzip required",
      "bytes",
    );
  });
  await openPage(browser, `${url}/rooms/${ROOM_A.id}`, profile, true, profile.rtt, signal, async (page, cdp, api) => {
    await lastMessage(page).waitFor();
    await frame(page);
    const vitals = await page.evaluate(() => ({ lcp: window.measure.lcp, cls: window.measure.cls }));
    if (!vitals.lcp) throw new Error("Missing Room LCP observation");
    save("LCP Room (last 50)", vitals.lcp, profileName === "mobile" ? "<= 3000" : "<= 1000");
    save("CLS Room opening", await page.evaluate(() => window.measure.resetCls()), "<= 0.05", "score");
    for (let n = 1; n <= 9; n++) {
      const count = await conversation(page).getByRole("article").count();
      const start = await clock(page);
      await conversation(page).evaluate((element) => {
        element.scrollTop = 0;
        element.dispatchEvent(new Event("scroll", { bubbles: true }));
      });
      await page.waitForFunction(
        (expected) => document.querySelectorAll('[role="log"] article').length >= expected,
        count + 50,
      );
      await frame(page);
      save(`Older messages page ${n}`, (await clock(page)) - start, "<= 400");
    }
    save("CLS Room pagination", await page.evaluate(() => window.measure.resetCls()), "<= 0.05", "score");
    const loaded = await conversation(page).getByRole("article").count();
    if (loaded !== 500)
      throw new Error(`Expected 500 loaded Room messages before interaction measurements; got ${loaded}`);
    await conversation(page).evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await frame(page);
    const script = async () =>
      (await cdp.send("Performance.getMetrics")).metrics.find((metric) => metric.name === "ScriptDuration").value *
      1000;
    for (const type of ["presence", "typing"]) {
      if (type === "typing") await page.evaluate(() => window.measure.resetCls());
      const start = await script();
      await page.evaluate(
        ({ type, roomId, peer }) => {
          const source = window.measure.sources.findLast((item) => !item.closed);
          source.emit(`room.${type}`, {
            roomId,
            ...(type === "presence" ? { present: [peer] } : { typing: [{ type: "user", id: peer }] }),
          });
        },
        { type, roomId: ROOM_A.id, peer: PEER },
      );
      await frame(page);
      save(`Script per ${type} event (500)`, (await script()) - start, "<= 16");
      if (type === "typing")
        save("CLS Room typing", await page.evaluate(() => window.measure.resetCls()), "<= 0.05", "score");
    }
    // #468: the layout of 26 keys in the composer, with 500 messages in the conversation.
    const layout = async () =>
      (await cdp.send("Performance.getMetrics")).metrics.find((metric) => metric.name === "LayoutDuration").value *
      1000;
    const composer = page.getByRole("textbox", { name: "Message" });
    await composer.focus();
    await frame(page);
    const typed = await layout();
    await page.keyboard.type("Shipping the launch notes!");
    await frame(page);
    save("Layout per 26 keys in the composer (500)", (await layout()) - typed, "<= 70");
    await composer.fill("");
    await frame(page);
    await page.evaluate(() => {
      window.measure.interactions = [];
    });
    // #420: the Members panel became Room settings; the row keeps its name, so runs stay comparable.
    await page.getByRole("button", { name: "Room settings", exact: true }).click();
    await page.getByRole("complementary", { name: "Room settings" }).waitFor();
    await frame(page);
    save(
      "INP Members (500, single interaction)",
      await page.evaluate(() => Math.max(16, ...window.measure.interactions)),
      "<= 200",
    );
    await page.getByRole("button", { name: "Close Room settings" }).click();
    api.lastSeq = 600;
    const sourceCount = await page.evaluate(() => {
      window.measure.lastSeq = 600;
      const source = window.measure.sources.findLast((item) => !item.closed);
      source.onerror?.(new Event("error"));
      return window.measure.sources.length;
    });
    await page.waitForFunction((count) => window.measure.sources.length > count, sourceCount);
    await frame(page);
    const reads = api.reads;
    const start = await clock(page);
    // One browser task per SSE event, like EventSource delivery; a synchronous loop would hide the render cost.
    await page.evaluate(
      async ({ events, roomId }) => {
        const source = window.measure.sources.findLast((item) => !item.closed);
        for (const event of events) {
          source.emit("room.event", { roomId, event });
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      },
      { events: Array.from({ length: 100 }, (_, i) => message(501 + i)), roomId: ROOM_A.id },
    );
    await lastMessage(page, 600).waitFor();
    await frame(page);
    save("Reconnect burst (100, after ready)", (await clock(page)) - start, "<= 1000");
    // Include debounced read acknowledgements; this wait is outside the burst-to-frame duration.
    await page.waitForTimeout(2500);
    save("POST /read in burst", api.reads - reads, "<= 2", "requests");
  });
  // The navigation goals use 150 ms per API round trip and CPU 1x on both viewport sizes.
  const navigation = { ...profile, cpu: 1 };
  await openPage(browser, `${url}/rooms/${ROOM_B.id}`, navigation, true, 150, signal, async (page) => {
    await lastMessage(page).waitFor();
    const sidebar = page.getByRole("navigation", { name: "Sidebar" });
    const mobileSidebar = !(await sidebar.isVisible());
    // #478: below the breakpoint the sidebar is a drawer, opened by its own button.
    if (mobileSidebar) await page.getByRole("button", { name: "Open sidebar", exact: true }).click();
    const start = await clock(page);
    await page.getByRole("navigation", { name: "Sidebar" }).getByText(ROOM_A.name, { exact: true }).click();
    if (mobileSidebar) await page.keyboard.press("Escape");
    // On the current narrow layout the persistent sidebar can squeeze the title to zero width (#449 reflow).
    // The opening clock ends on the new conversation, without changing the approved layout to measure it.
    await page.getByRole("heading", { name: ROOM_A.name, exact: true }).waitFor({ state: "attached" });
    await lastMessage(page).waitFor();
    await frame(page);
    save("Open Room via sidebar (150 ms, CPU 1x)", (await clock(page)) - start, "<= 220");
    // A fresh page/context is required for cold opening, not reload with a populated module cache.
  });
  await openPage(browser, `${url}/rooms/${ROOM_A.id}`, navigation, true, 150, signal, async (page) => {
    await lastMessage(page).waitFor();
    await frame(page);
    save("Open Room via link (150 ms, CPU 1x)", await clock(page), "<= 1100");
    const protocols = await page.evaluate(() => [
      ...new Set(
        performance
          .getEntriesByType("resource")
          .filter((resource) => new URL(resource.name).pathname.endsWith(".js"))
          .map((resource) => resource.nextHopProtocol),
      ),
    ]);
    if (protocol !== undefined && protocols.join() !== protocol) {
      throw new Error(`Expected the Room's scripts over ${protocol}; they came over ${protocols.join(", ")}`);
    }
    // #679: the entry's landscape is the sign-in page's alone; a Room's link that downloads it shares the bandwidth
    // with the entry's JS.
    const image = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .filter((resource) => new URL(resource.name).pathname.includes("agora-landscape"))
        .reduce((total, resource) => total + resource.encodedBodySize, 0),
    );
    save("Entry image on Room link", image / 1000, "0", "kB");
  });
  return values;
}
