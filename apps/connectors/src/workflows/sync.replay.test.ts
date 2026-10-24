import { readFileSync } from "node:fs";
import { Worker } from "@temporalio/worker";
import { expect, it } from "vitest";
import { workflowInterceptorModules, workflowsPath } from "../worker.ts";

// #317: a sync's workflow runs for as long as its connector is synced, so every deploy finds syncs open, and each one
// replays its history on the new code. Each history was recorded by `bun run histories:record before-317` on the
// workflows as development had them before #317 (e3230fd), on Temporal's development server: a sync through its load
// and a cycle (Notion's with a sweep), a batch failing for now past its 12 attempts, and a batch refused for good. The
// current code must replay each one without a nondeterminism error (`patched("sync-delayed-317")`).

const histories = [
  "notion-sync-cycled",
  "notion-sync-unavailable",
  "notion-sync-refused",
  "drive-sync-cycled",
  "drive-sync-unavailable",
  "drive-sync-refused",
];

// fails if: a change to a sync's workflow without `patched()` breaks the syncs started before it
it.each(histories)("the history %s, recorded before #317, replays on the current workflow", async (name) => {
  const history = JSON.parse(readFileSync(new URL(`./histories/before-317/${name}.json`, import.meta.url), "utf8"));

  const replayed = Worker.runReplayHistory(
    { workflowsPath, interceptors: { workflowModules: workflowInterceptorModules } },
    history,
  );

  await expect(replayed).resolves.toBeUndefined();
});
