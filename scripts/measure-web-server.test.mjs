import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { serveBuild } from "./measure-web-server.mjs";

// fails if: compression lies about its body, the SPA link fails or gets the sign-in page's document, or the sign-in or
// invite page does not (#679), an API
// request escapes, or close leaves its port listening
test("the isolated server serves the built SPA with optional gzip and releases its port", async (t) => {
  const directory = execFileSync("/usr/bin/mktemp", ["-d"], { encoding: "utf8" }).trim();
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, "assets"));
  writeFileSync(join(directory, "index.html"), "<h1>Production</h1>");
  writeFileSync(join(directory, "app.html"), "<h1>App</h1>");
  writeFileSync(join(directory, "assets/app.js"), 'console.log("production");');
  for (const compressed of [true, false]) {
    const server = await serveBuild(directory, compressed);
    try {
      const response = await fetch(`${server.url}/assets/app.js`);
      assert.equal(response.headers.get("content-encoding"), compressed ? "gzip" : null);
      assert.equal(await response.text(), 'console.log("production");');
      assert.equal(await (await fetch(`${server.url}/rooms/room_test`)).text(), "<h1>App</h1>");
      for (const entry of ["/", "/sign-in", "/invite"]) {
        assert.equal(await (await fetch(`${server.url}${entry}`)).text(), "<h1>Production</h1>");
      }
      assert.equal((await fetch(`${server.url}/api/me`)).status, 502);
      assert.equal((await fetch(`${server.url}/assets/missing.js`)).status, 404);
    } finally {
      await server.close();
    }
    await assert.rejects(fetch(server.url), /fetch failed/);
  }
});
