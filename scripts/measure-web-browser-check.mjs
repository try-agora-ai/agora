// Browser-dependent regression checks stay outside verify, like the measurement itself (#456).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { measureSample } from "./measure-web-browser.mjs";
import { serveBuild } from "./measure-web-server.mjs";

const directory = execFileSync("/usr/bin/mktemp", ["-d"], { encoding: "utf8" }).trim();
const previousTmp = process.env.TMPDIR;
let server;
let browser;
try {
  execFileSync(
    process.execPath,
    [
      fileURLToPath(new URL("../apps/web/node_modules/vite/bin/vite.js", import.meta.url)),
      "build",
      "--outDir",
      directory,
      "--emptyOutDir",
      "--logLevel",
      "error",
    ],
    {
      cwd: fileURLToPath(new URL("../apps/web", import.meta.url)),
      env: { ...process.env, NODE_ENV: "production" },
      timeout: 300_000,
    },
  );
  process.env.TMPDIR = directory;
  server = await serveBuild(directory, true);
  browser = await chromium.launch({ headless: true });

  // fails if: the report saves CLS before pagination/typing or carries the preceding phase's score forward
  await test("the report attributes 250 px layout shifts to pagination and typing separately", async () => {
    const workloads = [];
    const readies = [];
    const instrumented = {
      async newContext(options) {
        const context = await browser.newContext(options);
        await context.exposeBinding("recordWorkload", (_, count) => workloads.push(count));
        await context.exposeBinding("recordReady", (_, data) => readies.push(data));
        await context.addInitScript(() => {
          let transport = window.EventSource;
          Object.defineProperty(window, "EventSource", {
            get: () => transport,
            set: (Base) => {
              transport = class extends Base {
                emit(type, data) {
                  if (type === "ready") window.recordReady(data);
                  return super.emit(type, data);
                }
              };
            },
          });
        });
        await context.addInitScript(() => {
          document.addEventListener("DOMContentLoaded", () => {
            document.addEventListener(
              "click",
              (event) => {
                if (event.target.closest("button")?.getAttribute("aria-label") === "Room settings")
                  window.recordWorkload(document.querySelectorAll('[role="log"] article').length);
              },
              true,
            );
            let paginated = false;
            let typed = false;
            new MutationObserver(() => {
              const articles = document.querySelectorAll('[role="log"] article').length;
              const typing = document.body.textContent.includes("is typing");
              if ((!paginated && articles >= 100) || (!typed && typing)) {
                if (typing) typed = true;
                else paginated = true;
                const banner = document.createElement("div");
                banner.style.height = "250px";
                banner.textContent = "Injected layout shift";
                document.body.prepend(banner);
              }
            }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
          });
        });
        return context;
      },
    };
    let values;
    await assert.doesNotReject(async () => {
      values = await measureSample(instrumented, server.url, "desktop", AbortSignal.timeout(300_000));
    }, "the complete workload must reach the interaction measurements");
    assert.ok(
      readies.some((ready) => ready.rooms.some((room) => room.lastSeq === 600)),
      "the reconnect ready advertises the complete 100-event replay before the measurement",
    );
    assert.deepEqual(workloads, [500], "Members is measured with all 500 messages in the DOM");
    console.log(
      "Injected report metrics (one sample):",
      JSON.stringify(Object.fromEntries(Object.entries(values).filter(([label]) => label.startsWith("CLS Room")))),
    );
    assert.ok(values["CLS Room opening"]?.value < 0.05, "opening excludes the later injected shifts");
    assert.ok(values["CLS Room pagination"]?.value > 0.1, "pagination reports the injected 250 px shift");
    assert.ok(values["CLS Room typing"]?.value > 0.1, "typing reports its own injected 250 px shift");
    assert.ok(
      values["CLS Room typing"].value < values["CLS Room pagination"].value,
      "typing does not inherit pagination's larger score",
    );
  });

  // fails if: a disabled pagination loop silently measures 50 messages as a workload of 500
  await test("the measurement rejects incomplete history before measuring 500-message interactions", async () => {
    const source = readFileSync(new URL("./measure-web-browser.mjs", import.meta.url), "utf8");
    const incomplete = source.replace("n <= 9", "n <= 0");
    assert.match(incomplete, /n <= 0/, "the review's pagination mutation must be applied");
    const module = await import(
      `data:text/javascript;base64,${Buffer.from(incomplete.replace('"./measure-web-fixtures.mjs"', JSON.stringify(new URL("./measure-web-fixtures.mjs", import.meta.url).href))).toString("base64")}`
    );
    await assert.rejects(module.measureSample(browser, server.url, "desktop", AbortSignal.timeout(300_000)), {
      message: "Expected 500 loaded Room messages before interaction measurements; got 50",
    });
  });
} finally {
  await browser?.close();
  await server?.close();
  if (previousTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previousTmp;
  rmSync(directory, { recursive: true, force: true });
}
