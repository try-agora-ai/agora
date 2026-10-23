import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { rustBinaries } from "./docker.ts";

// fails if: the cleanup of the binaries is handed over only after both builds, so a vault build that fails leaves the
// Core's binary behind (review of #331)
test("a vault build that fails after the Core's still leaves the cleanup that removes the Core's binary", async () => {
  const parent = await mkdtemp(join(tmpdir(), "agora-e2e-binaries-"));
  const dir = join(parent, "run");
  const cleanups: Array<() => Promise<void>> = [];
  try {
    const build = async (crate: "core" | "credentials", into: string) => {
      if (crate === "credentials") throw new Error("the vault's build failed");
      await mkdir(into, { recursive: true });
      await writeFile(join(into, "agora-core"), "binary");
      return join(into, "agora-core");
    };

    await assert.rejects(
      rustBinaries(dir, (cleanup) => cleanups.push(cleanup), build),
      /the vault's build failed/,
    );
    assert.equal(existsSync(join(dir, "agora-core")), true);
    for (const cleanup of cleanups) await cleanup();

    assert.equal(existsSync(dir), false);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
