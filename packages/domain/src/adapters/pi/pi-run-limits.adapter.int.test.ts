import { afterEach, expect, it } from "vitest";
import { generateRunReply, queueRuns } from "../../modules/runs/index.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeOpenAiResponses } from "../../testing/fakes/openai-responses.ts";
import { collectionInRoom } from "../../testing/library.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { createOpenAiModels } from "../openai/openai-models.ts";
import { createPiAgentRuntime } from "./pi-agent-runtime.ts";

// #250: a run's limits (ADR-0036) met by the real pi loop and the real provider SDK, OpenAI faked at the network edge:
// what the tools spend is seen before the next call to the model.

let fake: FakeOpenAiResponses;

afterEach(async () => {
  await fake?.stop();
});

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

// fails if: the time a tool took is not counted before the next call to the model, so a run past its active time
// buys one more call and only drops its reply after paying for it (2nd review of #282)
it("a search that takes the run past its active time stops the reply before the next call to the model", async () => {
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ modelProviders: [createOpenAiModels()], clock: { now: () => new Date(now) } });
  const { owner, roomId, requestSeq, agentId } = await roomWithAgent(deps, ada, "@Atlas when do we ship?", {
    model: "gpt-6-luna",
  });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await collectionInRoom(deps, owner, roomId, {
    name: "Launch",
    source: { name: "Acme Notion", kind: "notion" },
    documents: [{ documentId: "page-launch-plan", title: "Launch plan", text: "We ship on Friday." }],
  });
  // The OAuth fake answers every fetch while installed; the sign-in is done, and the provider SDK needs the network.
  deps.oauth.restore();
  const search = deps.libraryIndex.search.bind(deps.libraryIndex);
  deps.libraryIndex.search = async (...args) => {
    now += 1_001;
    return search(...args);
  };
  fake = new FakeOpenAiResponses().willAnswer(
    { kind: "tool_call", name: "search_library", args: { query: "ship" }, usage: { input: 100, output: 10 } },
    { kind: "reply", text: "Friday.", usage: { input: 200, output: 5 } },
  );
  const agentRuntime = createPiAgentRuntime({ apiKey: "test-key", baseUrl: await fake.start() });

  const reply = await generateRunReply({ ...deps, agentRuntime }, owner, {
    runId: run.runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: { maxSteps: 64, maxActiveMs: 1_000, maxCostMicroUsd: 5_000_000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    unknownUsageCalls: 0,
    onSpent: () => undefined,
    onProgress: () => undefined,
  });

  expect(fake.requests).toHaveLength(1);
  expect(reply.ok && reply.value.kind === "limit_reached" && reply.value.limit).toBe("active_time_limit");
});
