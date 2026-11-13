import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { AgentRuntimeError } from "../../ports/agent-runtime.ts";
import { createPiAgentRuntime } from "./pi-agent-runtime.ts";

// QA in staging (2026-11-13): every subscription run failed in a second, with no HTTP status, and was recorded as
// "model refused"; nothing said why. A credential failure now carries its reason, a closed set safe to log.

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

// fails if: a subscription credential that cannot be read fails with no reason to tell it from a refusal of the model
it("a subscription credential that cannot be read fails with its reason", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agora-model-failure-"));
  directories.push(directory);
  await writeFile(join(directory, "openai-codex.json"), "not json");
  const runtime = createPiAgentRuntime({
    apiKey: "sk-test",
    subscriptions: { codex: '{"type":"oauth"}', workspaceIds: ["internal"], directory },
  });

  const failure = await runtime
    .reply({
      workspaceId: "internal",
      model: "gpt-6-luna",
      systemPrompt: "Answer briefly",
      messages: ["hi"],
      signal: new AbortController().signal,
      afterModelCall: () => true,
      mayCallModelAgain: () => true,
      onProgress: () => undefined,
    })
    .catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(AgentRuntimeError);
  expect(failure).toMatchObject({ retryable: false, reason: "credential_read" });
});
