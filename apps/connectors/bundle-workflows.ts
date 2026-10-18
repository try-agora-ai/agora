// The workflows bundled ahead, as in the run worker (#18, item 14): the image loads them with `workflowBundle` and has
// no webpack work to do when it starts. `bun run build` runs this before bundling the service's entry.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bundleWorkflowCode } from "@temporalio/worker";
import { workflowInterceptorModules, workflowsPath } from "./src/worker.ts";

const out = fileURLToPath(new URL("./dist/workflow-bundle.js", import.meta.url));
mkdirSync(fileURLToPath(new URL("./dist/", import.meta.url)), { recursive: true });
const { code } = await bundleWorkflowCode({ workflowsPath, workflowInterceptorModules });
writeFileSync(out, code);
