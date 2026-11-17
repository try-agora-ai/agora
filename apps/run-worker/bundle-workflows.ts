// The workflows bundled ahead (#18, item 14): the image loads them with `workflowBundle` and has no webpack work to do
// when it starts. `bun run build` runs this before bundling the worker's entry.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bundleWorkflowCode } from "@temporalio/worker";
import { callWorkflowsPath, workflowBundles, workflowInterceptorModules, workflowsPath } from "./src/worker.ts";

const dist = new URL("./dist/", import.meta.url);
mkdirSync(fileURLToPath(dist), { recursive: true });
// #1070: one bundle without a call's workflow and one with it; the worker loads the second only with the meeting bot.
for (const [name, path] of [
  [workflowBundles.plain, workflowsPath],
  [workflowBundles.calls, callWorkflowsPath],
] as const) {
  const { code } = await bundleWorkflowCode({ workflowsPath: path, workflowInterceptorModules });
  writeFileSync(fileURLToPath(new URL(name, dist)), code);
}
