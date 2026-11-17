import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { joinRoom } from "../../testing/join-room.ts";
import { scenario, TEXT } from "../../testing/memory-maintenance.ts";
import { personIn } from "../../testing/people.ts";
import { postMessage } from "../rooms/index.ts";
import { maintainRoomMemory } from "./maintain-room-memory.ts";
import { listRoomMemory } from "./read-memory.ts";

// fails if: malformed verification of one candidate prevents another candidate from being admitted
it("refuses only the malformed verification and completes the remaining batch", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [{ ...candidate, statement: "Another important decision for tomorrow" }, candidate],
      }),
    )
    .willReply("not json")
    .willReply(JSON.stringify(verdict));
  const result = await maintainRoomMemory(deps, actor, { throughSeq: seq });
  expect(result.ok && result.value.admitted).toBe(1);
  expect(result.ok && result.value.processedThroughSeq).toBe(seq);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items.map((item) => item.statement)).toEqual([TEXT]);
  expect(JSON.stringify(deps.logger.lines)).toContain("invalid_output");
  expect(JSON.stringify(deps.logger.lines)).not.toContain(TEXT);
});

// fails if: extraction errors have no safe category, leak content, retry deterministically invalid output or exceed the provider retry cap
it.each(["transient", "invalid_output", "timeout"])(
  "reports total extraction failure as %s without advancing",
  async (category) => {
    const { deps, seq, actor } = await scenario();
    if (category === "transient") deps.agentRuntime.willFail(503, true).willFail(503, true).willFail(503, true);
    if (category === "invalid_output") deps.agentRuntime.willReply(`{"wrong":"${TEXT}"}`);
    const result = await maintainRoomMemory(deps, actor, {
      throughSeq: seq,
      ...(category === "timeout" && { signal: AbortSignal.abort() }),
    });
    expect(result.ok || result.error.code).toBe("model_unavailable");
    expect(deps.logger.lines).toContainEqual(
      expect.objectContaining({ msg: "memory maintenance", category, coveredEvents: 0 }),
    );
    expect(JSON.stringify(deps.logger.lines)).not.toContain(TEXT);
    expect(deps.agentRuntime.calls).toHaveLength(category === "transient" ? 3 : category === "timeout" ? 0 : 1);
    deps.agentRuntime.willReply('{"candidates":[]}');
    const retry = await maintainRoomMemory(deps, actor, { throughSeq: seq });
    expect(retry.ok && retry.value.replayed).toBe(false);
  },
);

// fails if: the maintenance line hides why the model could not be called (#1072: staging read only model_unavailable)
it("names the runtime's reason when the model cannot be called", async () => {
  const { deps, seq, actor } = await scenario();
  deps.agentRuntime.willFailBeforeAnswer("oauth_auth");
  const result = await maintainRoomMemory(deps, actor, { throughSeq: seq });
  expect(result.ok || result.error.code).toBe("model_unavailable");
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ msg: "memory maintenance", reason: "model_unavailable", modelFailure: "oauth_auth" }),
  );
});

// fails if: the model cannot name Room members, gets no current date, ignores its configured model or sees unrelated workspace members
it("supplies Room names and today's date using the configured maintenance model", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  const member = await personIn(
    deps,
    auth.workspaceId,
    { subject: "bruno", email: "bruno@acme.test", name: "Bruno" },
    "member",
  );
  await joinRoom(deps, member.headers, roomId);
  await personIn(
    deps,
    auth.workspaceId,
    { subject: "outsider", email: "outside@acme.test", name: "Unrelated Person" },
    "member",
  );
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory({ ...deps, memoryMaintenanceModel: "maintenance-model" }, actor, { throughSeq: seq });
  for (const call of deps.agentRuntime.calls) {
    expect(call.model).toBe("maintenance-model");
    const data = call.messages.join(" ");
    expect(data).toContain("Ada");
    expect(data).toContain("Bruno");
    expect(data).toContain("2026-11-10");
    expect(data).not.toContain("Unrelated Person");
  }
});

// fails if: an invented validity date from the model replaces the timestamp of the oldest cited source
it("defaults validity to the oldest evidence timestamp and accepts only a quoted model date", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items[0]?.validFrom).toEqual(new Date("2026-11-10T12:00:00Z"));
  const quoted = "On 2026-11-09 the team decided to use the new supplier";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: quoted });
  if (!posted.ok) throw new Error(posted.error.code);
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [{ ...candidate, statement: quoted, evidence: [{ seq: posted.value.event.seq, quote: quoted }] }],
      }),
    )
    .willReply(JSON.stringify({ ...verdict, validFrom: "2026-11-09T00:00:00Z" }));
  await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  const after = await listRoomMemory(deps, auth, { roomId });
  expect(after.ok && after.value.items.find((item) => item.statement === quoted)?.validFrom).toEqual(
    new Date("2026-11-09T00:00:00Z"),
  );
});

// fails if: exact citations without offsets or with wrong offsets are refused, or repeated text resolves to its last occurrence
it.each(["missing", "wrong"])("locates literal evidence with %s offsets at the first occurrence", async (offsets) => {
  const { deps, auth, roomId, actor, candidate, verdict } = await scenario();
  const posted = await postMessage(deps, auth, {
    roomId,
    eventId: randomUUID(),
    text: `Confirmed: ${TEXT}. Again: ${TEXT}`,
  });
  if (!posted.ok) throw new Error(posted.error.code);
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [
          {
            ...candidate,
            evidence: [
              { seq: posted.value.event.seq, quote: TEXT, ...(offsets === "wrong" && { start: 1000, end: 2000 }) },
            ],
          },
        ],
      }),
    )
    .willReply(JSON.stringify(verdict));
  const result = await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  expect(result.ok && result.value.admitted).toBe(1);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items[0]?.admission?.evidence).toMatchObject([{ start: 11, end: 58, quote: TEXT }]);
});

// fails if: one invalid extraction candidate invalidates valid candidates in the same response
it("refuses malformed extracted candidates individually", async () => {
  const { deps, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime
    .willReply(JSON.stringify({ candidates: [{ kind: "unknown" }, candidate] }))
    .willReply(JSON.stringify(verdict));
  const result = await maintainRoomMemory(deps, actor, { throughSeq: seq });
  expect(result.ok && result.value.admitted).toBe(1);
  expect(deps.agentRuntime.calls).toHaveLength(2);
  expect(JSON.stringify(deps.logger.lines)).toContain("invalid_output");
});
