import { expect, it } from "vitest";
import type { AgentReply, AgentRuntime, AgentRuntimeInput } from "../../ports/agent-runtime.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { writeDraftRewrite } from "./draft-rewrites.ts";

// #709 (d), ADR-0084: the Run Worker's half of a draft's rewrite, on a real Valkey. The keys are what the API and the
// Run Worker agree on, so they are written out here.

const USAGE = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 2, costUsd: 0 };
const draft = JSON.stringify({ text: "we ship friday", style: "fix", model: "test-small" });
const ASK = { workspaceId: "ws1", roomId: "room1", userId: "user1", requestId: "req1" };
const KEY = "draft-rewrite:ws1:room1:user1:req1";

/** As the API asks: the draft, and the empty mark where the rewrite goes while it waits. */
async function asked(deps: ReturnType<typeof makeTestDeps>) {
  await deps.redis.putExpiring(KEY, draft, 60);
  await deps.redis.putExpiring(`${KEY}:result`, "", 60);
}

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
    contextWindow: () => undefined,
  };
  return { runtime, inputs };
}

// fails if: the Run Worker reads the draft from another key than the API's, leaves the rewrite where the API does not
// look, or leaves the draft behind
it("the draft is taken from the API's key, and the rewrite is left next to it", async () => {
  const deps = await connectedDeps();
  const model = new FakeAgentRuntime().willReply("  We ship on Friday.  ");
  await asked(deps);

  await writeDraftRewrite({ redis: deps.redis, agentRuntime: model }, ASK);

  expect(model.calls.map((call) => [call.model, call.messages])).toEqual([["test-small", ["we ship friday"]]]);
  expect(await deps.redis.take(`${KEY}:result`)).toBe("We ship on Friday.");
  expect(await deps.redis.take(KEY)).toBeNull();
});

// fails if: a draft that is not there (its time ran out, or the ask of another person or Room) reaches the model or
// fails the task
it.each([
  ["another workspace", { workspaceId: "ws2" }],
  ["another Room", { roomId: "room2" }],
  ["another person", { userId: "user2" }],
])("a draft that is not there, as one of %s, calls no model and leaves no rewrite", async (_, other) => {
  const deps = await connectedDeps();
  const model = new FakeAgentRuntime().willReply("Done.");
  await asked(deps);

  await writeDraftRewrite({ redis: deps.redis, agentRuntime: model }, { ...ASK, ...other });

  expect(model.calls).toEqual([]);
  expect(await deps.redis.take(`${KEY}:result`)).toBe("");
});

// fails if: the model is stopped before its first answer, or may go on calling itself after it
it("the model answers in one call, and is not called again", async () => {
  const deps = await connectedDeps();
  const { runtime, inputs } = answering({ kind: "finished", text: "Done.", usage: USAGE });
  await asked(deps);

  await writeDraftRewrite({ redis: deps.redis, agentRuntime: runtime }, ASK);

  const [input] = inputs;
  expect([input?.afterModelCall(USAGE), input?.mayCallModelAgain()]).toEqual([true, false]);
  expect(await deps.redis.take(`${KEY}:result`)).toBe("Done.");
});

// fails if: what the model wrote before its time ran out passes for a rewrite
it("a reply cut short leaves no rewrite, only the API's mark", async () => {
  const deps = await connectedDeps();
  const { runtime } = answering({ kind: "aborted", text: "We ship" });
  await asked(deps);

  await writeDraftRewrite({ redis: deps.redis, agentRuntime: runtime }, ASK);

  expect(await deps.redis.take(`${KEY}:result`)).toBe("");
});

// fails if: a rewrite that comes once the API stopped waiting (and took its mark) is left in Valkey
it("a rewrite that comes after the API stopped waiting is not left in Valkey", async () => {
  const deps = await connectedDeps();
  const model = new FakeAgentRuntime().willReply("We ship on Friday.");
  await deps.redis.putExpiring(KEY, draft, 60);

  await writeDraftRewrite({ redis: deps.redis, agentRuntime: model }, ASK);

  expect(model.calls).toHaveLength(1);
  expect(await deps.redis.take(`${KEY}:result`)).toBeNull();
});
