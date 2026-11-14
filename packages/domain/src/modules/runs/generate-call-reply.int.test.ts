import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { callWithLines, fakeCallServices } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { ATLAS, roomWithAgent } from "../../testing/runs.ts";
import { findLastSeq, postMessage } from "../rooms/index.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

// #1043: a reply spoken in a call comes from the call's own model, short and with the least reasoning the model takes,
// and never as an emoji reaction; a written reply in the same Room keeps the agent's model and the run's settings.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

const settings = {
  contextTokens: 10_000,
  maxOutputTokens: 4_000,
  runWait: { pollMs: 2_000, maxMs: 600_000 },
  searchTopK: { fallback: 8, byModel: {} },
  signal: new AbortController().signal,
  limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
  spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
  onSpent: () => undefined,
  unknownUsageCalls: 0,
  onProgress: () => undefined,
  call: {
    model: "gpt-6-luna",
    maxOutputTokens: 150,
    meetingFacts: async () => ({ startedAt: new Date("2026-01-01T00:00:00.000Z"), present: ["Ada"], title: null }),
  },
};

// fails if: a spoken reply keeps the agent's model, its output ceiling, the default reasoning or the subscription route,
// or may become an emoji reaction; or a written reply gets any of the call's settings
it("a reply spoken in a call uses the call's model, its ceiling and the least reasoning, with no reaction; a written one does not", async () => {
  const deps = makeTestDeps({ calls: fakeCallServices() });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "@Atlas hello");
  await callWithLines(deps, owner, { roomId, agentId, lines: ["Atlas, what is this meeting about?"], end: false });
  const line = await findLastSeq(deps.db, owner, roomId);
  const [spokenRun] = await queueRuns(deps, owner, { roomId, triggerSeq: line, agentIds: [agentId] });
  const written = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "@Atlas in writing" });
  if (!written.ok) throw new Error(written.error.code);
  const [writtenRun] = await queueRuns(deps, owner, {
    roomId,
    triggerSeq: written.value.event.seq,
    agentIds: [agentId],
  });
  const agentRuntime = new FakeAgentRuntime().willReply("I don't know yet.").willReply("In writing.");

  await generateRunReply({ ...deps, agentRuntime }, owner, { runId: spokenRun?.runId ?? "", ...settings });
  await generateRunReply({ ...deps, agentRuntime }, owner, { runId: writtenRun?.runId ?? "", ...settings });

  const [spoken, typed] = agentRuntime.calls;
  expect(spoken?.model).toBe("gpt-6-luna");
  expect(spoken?.maxOutputTokens).toBe(150);
  expect(spoken?.reasoning).toBe("least");
  expect(spoken?.route).toBe("api");
  expect(spoken?.systemPrompt).not.toContain("For social closure only");
  expect(spoken).not.toHaveProperty("spokenInCall");
  expect(typed?.model).toBe(ATLAS.model);
  expect(typed?.maxOutputTokens).toBe(4_000);
  expect(typed?.reasoning).toBeUndefined();
  expect(typed?.route).toBeUndefined();
  expect(typed?.systemPrompt).toContain("For social closure only");
});
