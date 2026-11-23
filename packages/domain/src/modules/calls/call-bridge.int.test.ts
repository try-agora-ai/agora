import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import { fakeCallMedia } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { listEvents, removeRoomMember } from "../rooms/index.ts";
import { receiveBridgeUtterance } from "./call-bridge.ts";
import { startCall } from "./start-call.ts";

const ADA = { subject: "ada", email: "ada@acme.test", name: "Ada" };
const BOB = { subject: "bob", email: "bob@acme.test", name: "Bob" };

// fails if: a turn of a member removed while it was being written reaches the Room after the removal (#1216): whether
// they are heard is decided under the Room's lock, not before it
it("a turn of a member removed meanwhile is not written after the removal", async () => {
  const deps = makeTestDeps({ callMedia: fakeCallMedia() });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);
  const bob = await memberOfRoom(deps, owner, roomId, BOB);
  const started = await startCall(deps, owner, { roomId, agentIds: [agentId], eventId: randomUUID() });
  if (!started.ok) throw new Error(started.error.code);
  const callId = started.value.callId;

  const [removal, turn] = await holdingRoom(roomId, async () => {
    // The removal waits at the Room's row first; the turn reads everything it reads before the lock behind it.
    const removed = await startAndWait(1, () =>
      removeRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: bob.userId }),
    );
    const written = await startAndWait(2, () =>
      receiveBridgeUtterance(deps, {
        callId,
        speaker: toPublicId("user", bob.userId),
        key: "bob-1",
        text: "One last thing.",
        durationMs: 900,
      }),
    );
    return [removed.pending, written.pending] as const;
  });

  expect((await removal).ok).toBe(true);
  expect(await turn).toEqual({ ok: true, value: null });
  const events = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
  expect(events.filter((event) => event.type === "call.utterance")).toEqual([]);
});
