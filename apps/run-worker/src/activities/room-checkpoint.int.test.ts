import { randomUUID } from "node:crypto";
import { createRoom, listRoomEvents, listRoomMemory, postMessage, readRoomCheckpoint } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, ownerOfNewWorkspace } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createCheckpointActivities } from "./room-checkpoint.ts";
import { createMemoryActivities } from "./room-memory.ts";

// fails if: a model failure after admission advances snapshot coverage or retry admits the same item/event twice
it("retries continuity after admission without duplicating memory or Room events", async () => {
  const deps = { ...makeTestDeps(), agentRuntime: new FakeAgentRuntime() };
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const room = await createRoom(deps, auth, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  const text = "We agree to launch the beta on 15 January";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw new Error(posted.error.code);
  const throughSeq = posted.value.event.seq;
  const request = { workspaceId: auth.workspaceId, roomId, throughSeq };
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [
          {
            kind: "decision",
            statement: text,
            evidence: [{ seq: throughSeq, start: 0, end: text.length, quote: text }],
          },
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
        validFrom: deps.clock.now().toISOString(),
      }),
    );
  const maintenance = createMemoryActivities(deps);
  const checkpoint = createCheckpointActivities(deps);
  expect(await maintenance.maintainRoomMemory(request)).toMatchObject({ admitted: 1, replayed: false });
  deps.agentRuntime.willReply("malformed output containing private text");
  await expect(checkpoint.publishRoomCheckpoint(request)).rejects.toThrow("Room checkpoint publication unavailable");
  const before = await readRoomCheckpoint(deps, auth, { roomId });
  expect(before.ok && before.value.snapshot).toBeNull();
  expect(await maintenance.maintainRoomMemory(request)).toMatchObject({ admitted: 0, replayed: true });
  deps.agentRuntime.willReply(
    JSON.stringify({ summary: `Goal: plan beta (message #${throughSeq}).`, sourceSeqs: [throughSeq] }),
  );
  expect(await checkpoint.publishRoomCheckpoint(request)).toMatchObject({
    status: "published",
    processedThroughSeq: throughSeq,
  });
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items).toHaveLength(1);
  const log = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  expect(log.ok && log.value.events.filter((event) => event.type === "memory.admitted")).toHaveLength(1);
  expect(deps.agentRuntime.calls).toHaveLength(4);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("private text");
});
