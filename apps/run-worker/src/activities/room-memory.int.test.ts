import { randomUUID } from "node:crypto";
import { createRoom, listRoomMemory, postMessage } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, ownerOfNewWorkspace } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createMemoryActivities } from "./room-memory.ts";

// fails if: the activity is a disconnected wrapper, borrows a human identity, or returns content to Temporal
it("maintains memory end to end and returns only metadata to the checkpoint workflow", async () => {
  const deps = { ...makeTestDeps(), agentRuntime: new FakeAgentRuntime() };
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const created = await createRoom(deps, auth, { name: "Launch" });
  if (!created.ok) throw new Error(created.error.code);
  const roomId = created.value.id;
  const text = "We have agreed to launch the beta on 15 January";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw new Error(posted.error.code);
  const seq = posted.value.event.seq;
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [
          { kind: "decision", statement: text, evidence: [{ seq, start: 0, end: text.length, quote: text }] },
        ],
      }),
    )
    .willReply(
      JSON.stringify({
        verdict: "supported",
        relevant: true,
        sensitive: false,
        explicitHumanAssertion: true,
        operation: "ADD",
        validFrom: posted.value.event.createdAt.toISOString(),
      }),
    );
  const activities = createMemoryActivities(deps);
  const input = { workspaceId: auth.workspaceId, roomId, throughSeq: seq };
  const result = await activities.maintainRoomMemory(input);
  expect(result.admitted).toBe(1);
  expect(result.processedThroughSeq).toBe(seq);
  expect(JSON.stringify(result)).not.toContain(text);
  const memory = await listRoomMemory(deps, auth, { roomId });
  expect(memory.ok && memory.value.items).toMatchObject([
    { confirmedBy: null, statement: text, admission: { evidence: [{ seq, quote: text }] } },
  ]);
  const { contestMemory } = await import("@agora/domain");
  if (!memory.ok || !memory.value.items[0]) throw new Error("Missing admitted item");
  await contestMemory(deps, auth, { roomId, memoryId: memory.value.items[0].id, eventId: randomUUID() });
  expect((await activities.maintainRoomMemory(input)).replayed).toBe(true);
  expect(deps.agentRuntime.calls).toHaveLength(2);
  const context = await listRoomMemory(deps, auth, { roomId, forContext: true });
  expect(context.ok && context.value.items).toEqual([]);
});
