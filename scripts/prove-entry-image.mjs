// Run from the repository root: node scripts/prove-entry-image.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync, statSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { fakeApi } from "./measure-web-fixtures.mjs";
import { serveBuild } from "./measure-web-server.mjs";

const directory = execFileSync("/usr/bin/mktemp", ["-d"], { encoding: "utf8" }).trim();
let browser;
let server;
try {
  execFileSync("bun", ["run", "--filter", "@agora/web", "build", "--outDir", directory, "--emptyOutDir"], {
    stdio: "ignore",
  });
  server = await serveBuild(directory, true);
  process.env.TMPDIR = directory;
  browser = await chromium.launch({ headless: true });
  const results = [];
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1440, height: 900 },
  ]) {
    const page = await browser.newPage({ viewport });
    await fakeApi(page, 0, false);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 150,
      downloadThroughput: 200000,
      uploadThroughput: 200000,
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const requests = [];
    cdp.on("Network.requestWillBeSent", (event) => {
      if (event.request.url.includes("agora-landscape"))
        requests.push({
          url: new URL(event.request.url).pathname,
          initiator: event.initiator.type,
          priority: event.request.initialPriority,
        });
    });
    await page.goto(server.url);
    await page.getByRole("heading", { name: "Welcome to Agora" }).waitFor();
    await page.locator("img").evaluateAll((images) => Promise.all(images.map((image) => image.decode())));
    await page.evaluate(() => document.fonts.ready);
    const info = await page
      .locator("img")
      .first()
      .evaluate((image) => {
        const resources = performance.getEntriesByType("resource");
        const resource = resources.find((entry) => entry.name === image.currentSrc);
        const entry = resources.find((entry) => /\/index-[^/]+\.js$/.test(entry.name));
        return {
          src: new URL(image.currentSrc).pathname,
          box: image.getBoundingClientRect().toJSON(),
          image: {
            start: resource.startTime,
            end: resource.responseEnd,
            bytes: resource.encodedBodySize,
            initiator: resource.initiatorType,
          },
          entryJs: { start: entry.startTime, end: entry.responseEnd },
        };
      });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].initiator, "parser");
    assert.equal(requests[0].priority, "High");
    assert.ok(info.image.start < info.entryJs.end);
    if (viewport.width === 390) {
      assert.match(info.src, /agora-landscape-640-/);
      assert.ok(info.image.bytes <= 40000);
    } else {
      assert.match(info.src, /agora-landscape-[^-]+\.webp$/);
      assert.equal(info.image.bytes, statSync("apps/web/src/assets/brand/agora-landscape.webp").size);
    }
    await page.screenshot({ path: `apps/web/proofs/460/after-${viewport.width}.png` });
    results.push({ viewport, dpr: 1, ...info, requests });
    await page.close();
  }
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/*.js", async (route) => {
    await gate;
    await route.continue();
  });
  const imageResponse = page.waitForResponse((response) => response.url().includes("agora-landscape"));
  await page.goto(server.url, { waitUntil: "commit" });
  const response = await imageResponse;
  assert.match(response.url(), /agora-landscape-640-/);
  assert.equal(await page.locator("#root").textContent(), "");
  assert.ok((await response.body()).length <= 40000);
  release();
  await page.close();
  writeFileSync(
    "apps/web/proofs/460/delivery.json",
    `${JSON.stringify(
      {
        results,
        withoutJavaScript: "640 px painting downloaded while all JS requests were held; root still empty",
      },
      null,
      2,
    )}\n`,
  );
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await server?.close();
  rmSync(directory, { recursive: true, force: true });
}
