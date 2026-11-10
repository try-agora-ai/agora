import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { scenario, TEXT } from "../../testing/memory-maintenance.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { createRoom, postMessage } from "../rooms/index.ts";
import { maintainRoomMemory } from "./maintain-room-memory.ts";
import { listRoomMemory } from "./read-memory.ts";

// fails if: unsupported/ambiguous/irrelevant material or a proposed date is silently admitted without a refusal reason
it.each(["ambiguous", "unsupported", "irrelevant", "sensitive", "discussion", "noop"])(
  "refuses %s with an observable reason",
  async (reason) => {
    const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
    const verification = {
      ...verdict,
      ...(reason === "ambiguous" || reason === "unsupported" ? { verdict: reason } : {}),
      ...(reason === "irrelevant" ? { relevant: false } : {}),
      ...(reason === "sensitive" ? { sensitive: true } : {}),
      ...(reason === "discussion" ? { explicitHumanAssertion: false } : {}),
      ...(reason === "noop" ? { operation: "NOOP" } : {}),
    };
    deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verification));
    const result = await maintainRoomMemory(deps, actor, { throughSeq: seq });
    expect(result.ok && result.value.admitted).toBe(0);
    const context = await listRoomMemory(deps, auth, { roomId, forContext: true });
    expect(context.ok && context.value.items).toEqual([]);
    expect(JSON.stringify(deps.logger.lines)).toContain('"reason"');
  },
);

// fails if: the system actor can read/extract another workspace or a personal conversation
it("never calls the model for a foreign workspace or a personal Room", async () => {
  const { deps, auth, roomId, seq, actor } = await scenario();
  const other = await ownerOfNewWorkspace(deps, { subject: "eve", email: "eve@globex.test", name: "Eve" }, "Globex");
  expect(
    (await maintainRoomMemory(deps, { ...actor, workspaceId: other.auth.workspaceId }, { throughSeq: seq })).ok,
  ).toBe(false);
  const { createConversation } = await import("../rooms/index.ts");
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  expect((await maintainRoomMemory(deps, { ...actor, roomId: conversation.value.id }, { throughSeq: 1 })).ok).toBe(
    false,
  );
  expect(deps.agentRuntime.calls).toHaveLength(0);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items).toEqual([]);
});

// fails if: semantic support bypasses literal evidence, range or deterministic statement limits
it.each(["quote", "future", "other_room", "short", "long", "rationale", "secret"])(
  "refuses %s at the server commit gate",
  async (reason) => {
    const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
    let changed = { ...candidate };
    if (reason === "quote")
      changed = { ...candidate, evidence: [{ ...candidate.evidence[0], quote: "A literal quote that never existed" }] };
    if (reason === "future") changed = { ...candidate, evidence: [{ ...candidate.evidence[0], seq: seq + 100 }] };
    if (reason === "other_room") {
      const other = await createRoom(deps, auth, { name: "Private" });
      if (!other.ok) throw new Error(other.error.code);
      const text = "The confidential launch is scheduled on 22 January";
      const foreign = await postMessage(deps, auth, { roomId: other.value.id, eventId: randomUUID(), text });
      if (!foreign.ok) throw new Error(foreign.error.code);
      changed = {
        ...candidate,
        statement: text,
        evidence: [{ seq: foreign.value.event.seq, start: 0, end: text.length, quote: text }],
      };
    }
    if (reason === "short") changed = { ...candidate, statement: "Too short" };
    if (reason === "long") changed = { ...candidate, statement: "x".repeat(281) };
    if (reason === "rationale") Object.assign(changed, { rationale: "x".repeat(501) });
    if (reason === "secret") changed = { ...candidate, statement: "The staging password: fixture-value" };
    deps.agentRuntime.willReply(JSON.stringify({ candidates: [changed] })).willReply(JSON.stringify(verdict));
    const result = await maintainRoomMemory(deps, actor, { throughSeq: seq });
    expect(result.ok && result.value.admitted).toBe(0);
    const panel = await listRoomMemory(deps, auth, { roomId });
    expect(panel.ok && panel.value.items).toEqual([]);
    expect(JSON.stringify(deps.logger.lines)).not.toContain(changed.statement);
  },
);

// fails if: agent-only evidence establishes a human agreement even when a verifier incorrectly claims authority
it("never admits an agent-only agreement even with a supporting verifier", async () => {
  const { deps, auth, roomId, actor, candidate, verdict } = await scenario();
  const { appendEvent } = await import("../rooms/index.ts");
  const { ok } = await import("../../platform/result.ts");
  const posted = await appendEvent(
    deps,
    auth,
    {
      roomId,
      eventId: randomUUID(),
      type: "message.posted",
      author: { type: "agent", id: randomUUID() },
      payload: { text: TEXT },
    },
    { authorize: async () => ok(undefined) },
  );
  if (!posted.ok) throw new Error(posted.error.code);
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [{ ...candidate, evidence: [{ ...candidate.evidence[0], seq: posted.value.event.seq }] }],
      }),
    )
    .willReply(JSON.stringify(verdict));
  const result = await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  expect(result.ok && result.value.admitted).toBe(0);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items).toEqual([]);
});

// fails if: malformed/absent candidate output is admitted or prevents the completed batch from advancing
it.each(["missing_verdict", "invalid_json", "invalid_date", "invalid_kind"])(
  "refuses %s without blocking the completed range",
  async (reason) => {
    const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
    deps.agentRuntime.willReply(
      JSON.stringify({ candidates: [{ ...candidate, ...(reason === "invalid_kind" ? { kind: "preference" } : {}) }] }),
    );
    if (reason !== "invalid_kind")
      deps.agentRuntime.willReply(
        reason === "invalid_json"
          ? "not json"
          : reason === "invalid_date"
            ? JSON.stringify({ ...verdict, validFrom: "tomorrow" })
            : "{}",
      );
    const result = await maintainRoomMemory(deps, actor, { throughSeq: seq });
    expect(result.ok && result.value.admitted).toBe(0);
    expect(result.ok && result.value.processedThroughSeq).toBe(seq);
    expect(JSON.stringify(deps.logger.lines)).toContain("invalid_output");
    const panel = await listRoomMemory(deps, auth, { roomId });
    expect(panel.ok && panel.value.items).toEqual([]);
    const replay = await maintainRoomMemory(deps, actor, { throughSeq: seq });
    expect(replay.ok && replay.value.replayed).toBe(true);
  },
);

// fails if: a later-ingested old claim or an exploratory suggestion replaces the agreed date
it.each(["backfill", "discussion"])("preserves the current decision against %s", async (reason) => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const before = await listRoomMemory(deps, auth, { roomId });
  if (!before.ok || !before.value.items[0]) throw new Error("Missing item");
  const text =
    reason === "discussion" ? "Vamos considerar dia 22" : "As of 2026-10-01 our old launch decision was 22 January";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw new Error(posted.error.code);
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [
          {
            ...candidate,
            statement: text,
            evidence: [{ seq: posted.value.event.seq, start: 0, end: text.length, quote: text }],
          },
        ],
      }),
    )
    .willReply(
      JSON.stringify({
        ...verdict,
        operation: "SUPERSEDE",
        targetId: before.value.items[0].id,
        ...(reason === "discussion"
          ? { verdict: "ambiguous", explicitHumanAssertion: false }
          : { validFrom: "2026-10-01T12:00:00Z" }),
      }),
    );
  const result = await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  expect(result.ok && result.value.admitted).toBe(0);
  const after = await listRoomMemory(deps, auth, { roomId });
  expect(after.ok && after.value.items.map((item) => item.statement)).toEqual([TEXT]);
});
