import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { roomDetail, USER } from "../apps/web/src/testing/web-fixtures.ts";
import { browserProbe, fakeApi, message, ROOM_A } from "./measure-web-fixtures.mjs";
import { serveBuild } from "./measure-web-server.mjs";

// Run with a local axe-core 4.10.3 bundle: node scripts/audit-conversation.mjs <axe.min.js> [composer|code|mentions|all].
// The audit tool stays outside the shipped dependencies; every run tests the actual production build.
const axeSource = readFileSync(process.argv[2], "utf8");
const finding = process.argv[3] ?? "all";
assert.ok(["composer", "code", "mentions", "all"].includes(finding));
const root = fileURLToPath(new URL("../", import.meta.url));
const directory = execFileSync("/usr/bin/mktemp", ["-d"], { encoding: "utf8" }).trim();
let browser;
let server;
try {
  execFileSync(
    process.execPath,
    [
      join(root, "apps/web/node_modules/vite/bin/vite.js"),
      "build",
      "--outDir",
      directory,
      "--emptyOutDir",
      "--logLevel",
      "error",
    ],
    {
      cwd: join(root, "apps/web"),
      env: { ...process.env, NODE_ENV: "production" },
      stdio: "inherit",
      timeout: 300_000,
    },
  );
  server = await serveBuild(directory, true);
  browser = await chromium.launch({ headless: true });
  const failures = [];
  for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      const page = await context.newPage();
      const api = await fakeApi(page, 0);
      const room = roomDetail(ROOM_A).body;
      room.agents = [];
      room.members = Array.from({ length: 20 }, (_, index) => ({
        userId: index === 0 ? USER.id : `user_0199e5c2-7f3a-7b4c-8d5e-${String(index).padStart(12, "0")}`,
        name: `Person ${String(index).padStart(2, "0")}`,
        role: "member",
      }));
      await page.route(`**/api/rooms/${ROOM_A.id}`, (route) => route.fulfill({ json: room }));
      await page.route("**/api/realtime/typing", (route) => route.fulfill({ status: 204 }));
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(browserProbe);
      const text = `\`\`\`ts\nconst wide = "${"x".repeat(200)}";\n\`\`\`\n\n> \`\`\`ts\n> const nested = true;\n> \`\`\`\n\n\`\`\`\nplain code\n\`\`\``;
      await page.route("**/api/rooms/*/events*", (route) =>
        route.fulfill({
          json: {
            events: [498, 499].map((seq) => ({
              ...message(498),
              seq,
              eventId: message(seq).eventId,
              payload: { text },
            })),
            lastSeq: 499,
          },
        }),
      );
      await page.goto(`${server.url}/rooms/${ROOM_A.id}`);
      const field = page.getByLabel("Message", { exact: true });
      await expect(field).toBeVisible();
      await expect(page.locator('[aria-label="Code"] pre')).toHaveCount(6);
      await page.evaluate(() => document.fonts.ready);
      await page.addScriptTag({ content: axeSource });
      assert.equal(await page.evaluate(() => window.axe.version), "4.10.3");
      for (const state of ["closed", "open", "dismissed"]) {
        if (state === "open") {
          await field.fill("@");
          await expect(page.getByRole("listbox", { name: "Mention" })).toBeVisible();
        } else if (state === "dismissed") {
          await field.press("Escape");
          await expect(page.getByRole("listbox", { name: "Mention" })).toHaveCount(0);
        }
        // fails if: a textarea has an unsupported role/state, or repeated code landmarks return to the Room
        const violations = await page.evaluate(async (mode) => {
          const options =
            mode === "composer"
              ? { runOnly: ["aria-allowed-role", "aria-allowed-attr", "aria-valid-attr-value"] }
              : mode === "code"
                ? { runOnly: ["landmark-unique", "scrollable-region-focusable"] }
                : {};
          const result = await window.axe.run(document, options);
          return result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) }));
        }, finding);
        console.log(JSON.stringify({ width, state, violations }));
        failures.push(...violations.map((violation) => ({ width, state, ...violation })));
      }
      if (finding === "mentions" || finding === "all") {
        for (const reducedMotion of ["reduce", "no-preference"]) {
          await page.emulateMedia({ reducedMotion });
          for (const focus of ["textbox", "listbox"]) {
            await field.fill("");
            await field.fill("@");
            const list = page.getByRole("listbox", { name: "Mention" });
            await expect(list.getByRole("option")).toHaveCount(20);
            await (focus === "textbox" ? field : list).focus();
            await list.evaluate((element) => {
              element.style.scrollBehavior = "smooth";
            });
            const active = list.getByRole("option", { selected: true });
            // fails if: the active option leaves the scrollport on ArrowDown, ArrowUp or wraparound.
            const visible = async (name) => {
              await expect(active).toHaveAccessibleName(name);
              expect(
                await active.evaluate((element) => {
                  const row = element.getBoundingClientRect();
                  const scrollport = element.parentElement.getBoundingClientRect();
                  return row.top >= scrollport.top && row.bottom <= scrollport.bottom;
                }),
              ).toBe(true);
            };
            await visible("Person 00");
            for (let index = 1; index <= 12; index++) {
              await page.keyboard.press("ArrowDown");
              await visible(`Person ${String(index).padStart(2, "0")}`);
            }
            for (let index = 11; index >= 0; index--) {
              await page.keyboard.press("ArrowUp");
              await visible(`Person ${String(index).padStart(2, "0")}`);
            }
            await page.keyboard.press("ArrowUp");
            await visible("Person 19");
            await page.keyboard.press("ArrowDown");
            await visible("Person 00");
            await page.keyboard.press("Escape");
            console.log(JSON.stringify({ width, reducedMotion, focus, mentionScroll: "passed" }));
          }
        }
      }
      if (finding === "code" || finding === "all") {
        const code = page.locator('[aria-label="Code"]').first();
        await code.scrollIntoViewIfNeeded();
        await code.focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        await expect(code).toBeFocused();
        await expect(code).toHaveAccessibleName("Code");
        const start = await code.evaluate((element) => element.scrollLeft);
        await page.keyboard.press("ArrowRight");
        await expect.poll(() => code.evaluate((element) => element.scrollLeft)).toBeGreaterThan(start);
        const evidence = await code.evaluate((element) => ({
          width: element.getBoundingClientRect().width,
          height: element.getBoundingClientRect().height,
          scrollLeft: element.scrollLeft,
          outlineStyle: getComputedStyle(element).outlineStyle,
          outlineWidth: getComputedStyle(element).outlineWidth,
        }));
        assert.notEqual(evidence.outlineStyle, "none");
        assert.ok(Number.parseFloat(evidence.outlineWidth) > 0);
        console.log(JSON.stringify({ width, keyboardCode: evidence }));
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(api.errors, []);
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(failures, [], "Production Room axe violations");
} finally {
  await browser?.close();
  await server?.close();
  rmSync(directory, { recursive: true, force: true });
  console.log("Cleanup: browser, audit server and temporary production build removed.");
}
