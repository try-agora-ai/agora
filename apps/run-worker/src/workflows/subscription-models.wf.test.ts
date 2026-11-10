import { runWorkflowId } from "@agora/contracts";
import { createPiAgentRuntime, createTemporalRunLauncher, listWorkspaceRuns, queueRuns } from "@agora/domain";
import { makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { runWorkerFor, startTemporal, untilStarted } from "../testing/temporal.ts";

let env: TestWorkflowEnvironment;
let launcher: ReturnType<typeof createTemporalRunLauncher>;
beforeAll(async () => {
  env = await startTemporal();
  launcher = createTemporalRunLauncher({ address: env.address, namespace: env.namespace ?? "default" });
});
afterAll(async () => {
  await launcher?.close();
  await env?.teardown();
});
afterEach(() => vi.restoreAllMocks());
const ada = { subject: "ada", email: "ada@test.dev", name: "Ada" };

// fails if: a subscription-only model outside the allowlist calls the provider or is saved as model_refused
it("records model_unavailable when a forced subscription model is blocked by workspace", async () => {
  const deps = makeTestDeps({
    modelProviders: [{ listModels: async () => [{ id: "claude-sonnet-4-6", name: "Claude", provider: "anthropic" }] }],
  });
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, undefined, {
    model: "claude-sonnet-4-6",
  });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("No run queued");
  const request = {
    ...run,
    roomId,
    agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  };
  const runtime = createPiAgentRuntime({
    apiKey: "unused",
    subscriptions: { directory: "/unused", anthropic: "secret-canary", workspaceIds: [] },
  });
  const provider = vi.spyOn(globalThis, "fetch");
  const worker = await runWorkerFor(env, runtime, { deps });
  expect(
    await worker.runUntil(async () => {
      await launcher.launch(request);
      await untilStarted(env, request.runId);
      return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
    }),
  ).toEqual({ outcome: "model_unavailable" });
  expect(provider).not.toHaveBeenCalled();
  const saved = await listWorkspaceRuns(deps, owner, { limit: 10 });
  expect(saved.ok && saved.value.runs.map(({ status, outcome }) => ({ status, outcome }))).toEqual([
    { status: "failed", outcome: "model_unavailable" },
  ]);
});
