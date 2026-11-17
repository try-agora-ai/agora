import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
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

// fails if: a refresh the provider refuses (a revoked refresh token) reads as the volume failing, which points the
// diagnosis at the wrong place (review of #1068)
it("an expired credential whose refresh is refused fails with oauth_refresh", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agora-model-failure-"));
  directories.push(directory);
  vi.stubGlobal("fetch", async () => new Response('{"error":"invalid_grant"}', { status: 401 }));
  const access = `a.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "test" } })).toString("base64url")}.b`;
  const runtime = createPiAgentRuntime({
    apiKey: "sk-test",
    subscriptions: {
      codex: JSON.stringify({ type: "oauth", access, refresh: "revoked", expires: 0 }),
      workspaceIds: ["internal"],
      directory,
    },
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

  expect(failure).toMatchObject({ retryable: false, reason: "oauth_refresh" });
});
