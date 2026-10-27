import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildWeb } from "./web.ts";

// fails if: the end-to-end web is a production build, which drops the direct sign-in every spec starts with, now that
// the root .env's NODE_ENV=development no longer reaches `vite build` (#455)
test("the end-to-end web keeps the direct sign-in of a development build", async () => {
  const outDir = await mkdtemp(join(tmpdir(), "agora-e2e-web-"));
  try {
    await buildWeb(outDir);

    const assets = join(outDir, "assets");
    const scripts = (await readdir(assets)).filter((file) => file.endsWith(".js"));
    assert.notDeepEqual(scripts, []);
    const sources = await Promise.all(scripts.map((file) => readFile(join(assets, file), "utf8")));
    assert.equal(
      sources.some((source) => source.includes("people.$get(")),
      true,
    );
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
