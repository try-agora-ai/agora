import { expect, it } from "vitest";
import { scenario, TEXT } from "../../testing/memory-maintenance.ts";
import { grantCredits, setWorkspacePlan, usageCostBySource } from "../billing/index.ts";
import { inspectRoomCheckpoint } from "./checkpoint-work.ts";
import { maintainRoomMemory } from "./maintain-room-memory.ts";
import { publishRoomCheckpoint } from "./room-checkpoint.ts";

// #1338: the Room memory's calls to the model are usage events of the Room's workspace, and pause out of credits.

const SINCE = new Date(0);

// fails if: a call of the maintenance or of the checkpoint writes no usage event, a failed step's paid call is lost,
// the same attempt written again counts twice, or what the Room said reaches an event or a log line
it("each call of the memory is one usage event, also a failed one, once per attempt, without what was said", async () => {
  const { deps, actor, auth, seq, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply("invalid JSON with private source text", { inputTokens: 40, costUsd: 0.001 });
  await maintainRoomMemory(deps, actor, { throughSeq: seq, attempt: "wf-1:act-1:1" });
  deps.agentRuntime
    .willReply(JSON.stringify({ candidates: [candidate] }), { inputTokens: 120, outputTokens: 20, costUsd: 0.002 })
    .willReply(JSON.stringify(verdict), { inputTokens: 70, outputTokens: 10, costUsd: 0.001 });
  expect((await maintainRoomMemory(deps, actor, { throughSeq: seq, attempt: "wf-1:act-1:2" })).ok).toBe(true);
  deps.agentRuntime.willReply(JSON.stringify({ summary: "Summary canary must stay private", sourceSeqs: [seq] }), {
    inputTokens: 30,
    outputTokens: 5,
    costUsd: 0.0005,
  });
  expect((await publishRoomCheckpoint(deps, actor, seq, "wf-1:act-2:1")).ok).toBe(true);

  expect(await usageCostBySource(deps, auth, { since: SINCE })).toEqual([
    { source: "memory", events: 4, costMicroUsd: 4500, millicredits: 1350 },
  ]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(TEXT);
});

// fails if: out of credits with the switch on the memory is not held back, or it is held back with the switch off
it("out of credits with the switch on, the checkpoint waits; with the switch off, nothing changes", async () => {
  const { deps, actor, auth } = await scenario();
  // A day after the message: its checkpoint is due now.
  deps.clock = { now: () => new Date("2026-11-11T12:00:00Z") };
  const off = await inspectRoomCheckpoint(deps, actor);
  deps.billing = { enforcement: "on", runReserveMillicredits: 5_000 };
  await setWorkspacePlan(deps, auth, { plan: "enterprise", actor: "operator:test" });

  const on = await inspectRoomCheckpoint(deps, actor);

  expect({ off: off?.delayMs, on: on?.delayMs }).toEqual({ off: 0, on: 60_000 });
});

// fails if: a maintenance whose credits ran out after its first call still calls the model again (#1338)
it("out of credits after the extractor's call, the maintenance stops before the verifier and keeps its cursor", async () => {
  const { deps, actor, auth, seq, candidate } = await scenario();
  deps.billing = { enforcement: "on", runReserveMillicredits: 5_000, multiplier: 3 };
  await setWorkspacePlan(deps, auth, { plan: "enterprise", actor: "operator:test" });
  // 100 millicredits: enough to start, less than the extractor's call costs (600).
  await grantCredits(deps, auth, {
    kind: "top_up",
    amountMillicredits: 100,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "small",
  });
  // Only the extractor is scripted: a call of the verifier would fail loudly.
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] }), {
    inputTokens: 120,
    outputTokens: 20,
    costUsd: 0.002,
  });

  const paused = await maintainRoomMemory(deps, actor, { throughSeq: seq, attempt: "wf-1:act-1:1" });

  expect(paused).toEqual({ ok: false, error: { code: "out_of_credits" } });
  expect(await usageCostBySource(deps, auth, { since: SINCE })).toEqual([
    { source: "memory", events: 1, costMicroUsd: 2000, millicredits: 600 },
  ]);
});
