import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

// #18, item 13: Temporal's bundler takes a value of pi into a workflow and runs it (spike #7); the lint refuses it.

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const BIOME = fileURLToPath(new URL("../../../node_modules/.bin/biome", import.meta.url));
const written: string[] = [];

afterEach(() => {
  for (const file of written.splice(0)) rmSync(file, { force: true });
});

/** Lints `source` as a file of the workflows folder; the rules of that folder are those of its path. */
function lintAsWorkflow(source: string): { failed: boolean; output: string } {
  const file = fileURLToPath(new URL(`./workflows/probe-${randomUUID()}.ts`, import.meta.url));
  written.push(file);
  writeFileSync(file, source);
  const result = spawnSync(BIOME, ["lint", "--colors=off", file], { cwd: ROOT, encoding: "utf8" });
  return { failed: result.status !== 0, output: `${result.stdout}${result.stderr}` };
}

// fails if: a value of pi imported into a workflow passes the lint
it.each([
  ['import { Agent } from "@earendil-works/pi-agent-core";\nexport const agent = Agent;\n'],
  ['import { createModels } from "@earendil-works/pi-ai";\nexport const models = createModels;\n'],
  ['import "@earendil-works/pi-ai";\n'],
  ['export { Agent } from "@earendil-works/pi-agent-core";\n'],
  ['import { generateRunReply } from "@agora/domain";\nexport const generate = generateRunReply;\n'],
])("a workflow importing a value fails the lint: %s", (source) => {
  const { failed, output } = lintAsWorkflow(source);

  expect(failed).toBe(true);
  expect(output).toContain("A workflow takes only types");
});

// fails if: the rule also refuses a type, which a workflow needs to know what its activities return
// (pi itself is not a dependency of the worker: only the domain's adapter knows it)
it("a workflow importing only types of the domain and of the activities passes the lint", () => {
  const { failed, output } = lintAsWorkflow(
    'import type { AgentRuntime } from "@agora/domain";\nimport type { RunReply } from "../activities/index.ts";\n' +
      "export type Both = [AgentRuntime, RunReply];\n",
  );

  expect(output).not.toContain("A workflow takes only types");
  expect(failed).toBe(false);
});
