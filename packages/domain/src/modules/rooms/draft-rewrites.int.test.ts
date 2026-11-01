import { expect, it } from "vitest";
import type { AgentReply, AgentRuntime, AgentRuntimeInput } from "../../ports/agent-runtime.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { writeDraftRewrite } from "./draft-rewrites.ts";

// #709 (d), ADR-0084: the Run Worker's half of a draft's rewrite, on a real Valkey. The keys are what the API and the
// Run Worker agree on, so they are written out here.

const USAGE = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 2, costUsd: 0 };
const draft = JSON.stringify({ text: "we ship friday", style: "fix", model: "test-small" });

/** Valkey connected, as the Run Worker's is before it takes a task. */
async function connectedDeps() {
  const deps = makeTestDeps();
  await deps.redis.ping();
  return deps;
}

/** A model that answers `reply`, keeping what it was asked. */
function answering(reply: AgentReply) {
  const inputs: AgentRuntimeInput[] = [];
  const runtime: AgentRuntime = {
    reply: async (input) => {
      inputs.push(input);
      return reply;
    },
    readsImages: () => false,
  };
  return { runtime, inputs };
}

// fails if: the Run Worker reads the draft from another key than the API's, leaves the rewrite where the API does not
// look, or leaves the draft behind
it("the draft is taken from the API's key, and the rewrite is left next to it", async () => {
  const deps = await connectedDeps();
  const model = new FakeAgentRuntime().willReply("  We ship on Friday.  ");
  await deps.redis.putExpiring("draft-rewrite:ws1:req1", draft, 60);

  await writeDraftRewrite({ redis: deps.redis, agentRuntime: model }, { workspaceId: "ws1", requestId: "req1" });

  expect(model.calls.map((call) => [call.model, call.messages])).toEqual([["test-small", ["we ship friday"]]]);
  expect(await deps.redis.take("draft-rewrite:ws1:req1:result")).toBe("We ship on Friday.");
  expect(await deps.redis.take("draft-rewrite:ws1:req1")).toBeNull();
});

// fails if: a draft that is not there (its time ran out, or another workspace's id) reaches the model or fails the task
it("a draft that is not there calls no model and leaves no rewrite", async () => {
  const deps = await connectedDeps();
  const model = new FakeAgentRuntime().willReply("Done.");
  await deps.redis.putExpiring("draft-rewrite:ws1:req1", draft, 60);

  await writeDraftRewrite({ redis: deps.redis, agentRuntime: model }, { workspaceId: "ws2", requestId: "req1" });

  expect(model.calls).toEqual([]);
  expect(await deps.redis.take("draft-rewrite:ws2:req1:result")).toBeNull();
});

// fails if: the model is stopped before its first answer, or may go on calling itself after it
it("the model answers in one call, and is not called again", async () => {
  const deps = await connectedDeps();
  const { runtime, inputs } = answering({ kind: "finished", text: "Done.", usage: USAGE });
  await deps.redis.putExpiring("draft-rewrite:ws1:req1", draft, 60);

  await writeDraftRewrite({ redis: deps.redis, agentRuntime: runtime }, { workspaceId: "ws1", requestId: "req1" });

  const [input] = inputs;
  expect([input?.afterModelCall(USAGE), input?.mayCallModelAgain()]).toEqual([true, false]);
  expect(await deps.redis.take("draft-rewrite:ws1:req1:result")).toBe("Done.");
});

// fails if: what the model wrote before its time ran out passes for a rewrite
it("a reply cut short leaves no rewrite", async () => {
  const deps = await connectedDeps();
  const { runtime } = answering({ kind: "aborted", text: "We ship" });
  await deps.redis.putExpiring("draft-rewrite:ws1:req1", draft, 60);

  await writeDraftRewrite({ redis: deps.redis, agentRuntime: runtime }, { workspaceId: "ws1", requestId: "req1" });

  expect(await deps.redis.take("draft-rewrite:ws1:req1:result")).toBeNull();
});
