import { expect, it } from "vitest";
import type { AgentReply, AgentRuntime, AgentRuntimeInput, AgentUsage } from "../../ports/agent-runtime.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ASK_TTL_SECONDS, writeAgentAssist } from "./agent-assists.ts";

// #761, ADR-0083: the Run Worker's half of Metis in the agent's editor: one call to the model, within its ceiling of
// tokens, and the answer left next to the ask only while the API waits for it.

const usage = (outputTokens: number): AgentUsage => ({
  inputTokens: 10,
  outputTokens,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 10 + outputTokens,
  costUsd: 0,
});

/** A model that answers `reply`, and keeps what the reply was told by the callbacks it was given. */
function modelAnswering(reply: AgentReply) {
  const heard = { afterSmallCall: true, afterLargeCall: true, mayCallAgain: true };
  const runtime: AgentRuntime = {
    readsImages: () => false,
    async reply(input: AgentRuntimeInput) {
      heard.afterSmallCall = input.afterModelCall(usage(8_000));
      heard.afterLargeCall = input.afterModelCall(usage(8_001));
      heard.mayCallAgain = input.mayCallModelAgain();
      return reply;
    },
  };
  return { runtime, heard };
}

const ask = { workspaceId: "w1", userId: "u1", requestId: "q1" };
// ADR-0084: the keys are bound to the workspace and the person who asked, besides the ask's own id.
const ASK_KEY = "agent-assist:w1:u1:q1";
const ANSWER_KEY = "agent-assist:w1:u1:q1:result";
const stored = JSON.stringify({ model: "test-small", systemPrompt: "You are Metis.", messages: ["[Person]: hi"] });

/** Valkey connected, as the Run Worker's is before it takes a task. */
async function connectedDeps() {
  const deps = makeTestDeps();
  await deps.redis.ping();
  return deps;
}

/** The ask left in Valkey as the API leaves it, with the empty mark where the answer goes. */
async function asked(deps: ReturnType<typeof makeTestDeps>) {
  await deps.redis.putExpiring(ASK_KEY, stored, ASK_TTL_SECONDS);
  await deps.redis.putExpiring(ANSWER_KEY, "", ASK_TTL_SECONDS);
}

// fails if: the model may be called again, a call past the ceiling of tokens does not end the reply, the answer is not
// left trimmed next to the ask, or the ask stays in Valkey
it("the model is called once, a call past 8,000 tokens ends the reply, and the trimmed answer is left", async () => {
  const deps = await connectedDeps();
  await asked(deps);
  const model = modelAnswering({ kind: "finished", text: "  Here is a start.\n", usage: usage(5) });

  await writeAgentAssist({ redis: deps.redis, agentRuntime: model.runtime }, ask);

  expect(model.heard).toEqual({ afterSmallCall: true, afterLargeCall: false, mayCallAgain: false });
  expect(await deps.redis.take(ANSWER_KEY)).toBe("Here is a start.");
  expect(await deps.redis.take(ASK_KEY)).toBeNull();
});

// fails if: a reply stopped by the ceiling, or one cut short, leaves an answer
it.each<AgentReply>([
  { kind: "stopped", usage: usage(9_000) },
  { kind: "aborted", text: "Half an ans" },
])("a reply that did not finish (%j) leaves no answer", async (reply) => {
  const deps = await connectedDeps();
  await asked(deps);

  await writeAgentAssist({ redis: deps.redis, agentRuntime: modelAnswering(reply).runtime }, ask);

  expect(await deps.redis.take(ANSWER_KEY)).toBe("");
});

// fails if: an ask already gone, as one the API stopped waiting for, still calls the model
it("an ask that is gone does not call the model", async () => {
  const deps = await connectedDeps();
  let called = false;
  const runtime: AgentRuntime = {
    readsImages: () => false,
    async reply() {
      called = true;
      return { kind: "finished", text: "late", usage: usage(1) };
    },
  };

  await writeAgentAssist({ redis: deps.redis, agentRuntime: runtime }, ask);

  expect(called).toBe(false);
  expect(await deps.redis.take(ANSWER_KEY)).toBeNull();
});
