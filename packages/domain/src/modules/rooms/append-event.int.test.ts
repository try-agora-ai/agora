import { expect, it } from "vitest";
import { ok } from "../../platform/result.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { signIn } from "../../testing/sign-in.ts";
import { testWorker } from "../../testing/worker.ts";
import { resolveViewer } from "../identity/index.ts";
import { appendEvent } from "./append-event.ts";
import { createRoom } from "./create-room.ts";
import { createWorkspaceWithDefaultRoom } from "./create-workspace-with-default-room.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { parseRoomNotice, roomChannel } from "./room-channel.ts";

/** These tests write to the log directly: the permission of each operation is decided by its use case. */
const anyone = { authorize: async () => ok(undefined) };

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@example.com", name: "Ada" };

async function roomOfAda(deps: TestDeps) {
  const headers = await signIn(deps, "google", ada);
  const viewer = await resolveViewer(deps, headers);
  if (!viewer) throw new Error("no viewer after signing in");
  const created = await createWorkspaceWithDefaultRoom(deps, viewer, { name: "Acme" });
  if (!created.ok) throw new Error(created.error.code);
  const auth = (await resolveViewer(deps, headers))?.auth;
  if (!auth) throw new Error("the Owner must act in their workspace");
  const room = await createRoom(deps, auth, { name: "Product launch" });
  if (!room.ok) throw new Error(room.error.code);
  return { auth, roomId: room.value.id };
}

const eventIdOf = (n: number) => `0199e5c2-7f3a-7b4c-8d5e-${n.toString().padStart(12, "0")}`;

// fails if: two simultaneous writes to the same Room get the same seq or leave a gap (ADR-0010)
it("50 simultaneous writes to the same Room result in seq 1 to 50, without repetition or gap", async () => {
  const deps = makeTestDeps();
  const { auth, roomId } = await roomOfAda(deps);

  const results = await Promise.all(
    Array.from({ length: 50 }, (_, n) =>
      appendEvent(
        deps,
        auth,
        {
          roomId,
          eventId: eventIdOf(n),
          type: "message.posted",
          author: { type: "user", id: auth.userId },
          payload: { text: `message ${n}` },
        },
        anyone,
      ),
    ),
  );

  expect(results.filter((result) => !result.ok)).toEqual([]);
  const read = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  if (!read.ok) throw new Error(read.error.code);
  expect(read.value.events.map((event) => event.seq)).toEqual(Array.from({ length: 50 }, (_, n) => n + 1));
  expect(read.value.lastSeq).toBe(50);
});

const message = (auth: { userId: string }, roomId: string, n: number, text = `message ${n}`) => ({
  roomId,
  eventId: eventIdOf(n),
  type: "message.posted" as const,
  author: { type: "user" as const, id: auth.userId },
  payload: { text },
});

// fails if: sending the same event_id again creates a second event or consumes a seq
it("sending the same event_id again returns the stored event and does not consume a seq", async () => {
  const deps = makeTestDeps();
  const { auth, roomId } = await roomOfAda(deps);

  const first = await appendEvent(deps, auth, message(auth, roomId, 1), anyone);
  const again = await appendEvent(deps, auth, message(auth, roomId, 1, "a different text"), anyone);
  const next = await appendEvent(deps, auth, message(auth, roomId, 2), anyone);

  expect(first.ok && first.value.resent).toBe(false);
  expect(again.ok && again.value).toEqual({
    resent: true,
    event: {
      seq: 1,
      eventId: eventIdOf(1),
      type: "message.posted",
      author: { type: "user", id: auth.userId },
      payload: { text: "message 1" },
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    },
  });
  expect(next.ok && next.value.event.seq).toBe(2);
  const read = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  expect(
    read.ok && read.value.events.map((event) => [event.seq, event.type === "message.posted" && event.payload.text]),
  ).toEqual([
    [1, "message 1"],
    [2, "message 2"],
  ]);
});

// fails if: simultaneous resends of one event_id race past the check and write it twice
it("10 simultaneous sends of the same event_id write one event, and all get its seq", async () => {
  const deps = makeTestDeps();
  const { auth, roomId } = await roomOfAda(deps);

  const results = await Promise.all(
    Array.from({ length: 10 }, () => appendEvent(deps, auth, message(auth, roomId, 7), anyone)),
  );

  expect(results.map((result) => result.ok && result.value.event.seq)).toEqual(Array(10).fill(1));
  expect(results.filter((result) => result.ok && !result.value.resent)).toHaveLength(1);
  const read = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  expect(read.ok && read.value).toMatchObject({ lastSeq: 1, events: [{ seq: 1 }] });
});

// fails if: the seq is shared between Rooms instead of counted per Room
it("two Rooms count their seq independently", async () => {
  const deps = makeTestDeps();
  const { auth, roomId } = await roomOfAda(deps);
  const other = await createRoom(deps, auth, { name: "Design team" });
  if (!other.ok) throw new Error(other.error.code);

  await Promise.all([
    appendEvent(deps, auth, message(auth, roomId, 1), anyone),
    appendEvent(deps, auth, message(auth, other.value.id, 2), anyone),
    appendEvent(deps, auth, message(auth, roomId, 3), anyone),
  ]);

  const first = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  const second = await listRoomEvents(deps, auth, { roomId: other.value.id, limit: 100 });
  expect(first.ok && first.value.events.map((event) => event.seq)).toEqual([1, 2]);
  expect(second.ok && second.value.events.map((event) => event.seq)).toEqual([1]);
});

// fails if: appendEvent writes into a Room of another workspace
it("appendEvent refuses a Room of another workspace without writing to it", async () => {
  const deps = makeTestDeps();
  const acme = await roomOfAda(deps);
  const carlHeaders = await signIn(deps, "google", { subject: "google-carl", email: "carl@globex.test", name: "Carl" });
  const carlViewer = await resolveViewer(deps, carlHeaders);
  if (!carlViewer) throw new Error("no viewer");
  await createWorkspaceWithDefaultRoom(deps, carlViewer, { name: "Globex" });
  const carl = (await resolveViewer(deps, carlHeaders))?.auth;
  if (!carl) throw new Error("no workspace for Carl");

  const result = await appendEvent(deps, carl, message(carl, acme.roomId, 1), anyone);

  expect(result).toEqual({ ok: false, error: { code: "room_not_found" } });
  const read = await listRoomEvents(deps, acme.auth, { roomId: acme.roomId, limit: 100 });
  expect(read.ok && read.value).toEqual({ events: [], lastSeq: 0 });
});

// fails if: the log of the Room can be changed or emptied after the fact
it.each(['update room_event set payload = \'{"text":"rewritten"}\'', "delete from room_event"])(
  "the database refuses to change an event: %s",
  async (statement) => {
    const deps = makeTestDeps();
    const { auth, roomId } = await roomOfAda(deps);
    await appendEvent(deps, auth, message(auth, roomId, 1), anyone);

    await expect(testWorker().db.$client.query(`${statement} where room_id = $1`, [roomId])).rejects.toThrow(
      /room_event only receives inserts/,
    );

    const read = await listRoomEvents(deps, auth, { roomId, limit: 100 });
    expect(read.ok && read.value.events.map((event) => event.type === "message.posted" && event.payload.text)).toEqual([
      "message 1",
    ]);
  },
);

// fails if: the metrics lose their source, or the text of a message reaches the logs (ADR-0014)
it("each write logs ids, seq and timings, and a resend is logged apart, without the text", async () => {
  const deps = makeTestDeps();
  const { auth, roomId } = await roomOfAda(deps);

  await appendEvent(deps, auth, message(auth, roomId, 1, "secret plan"), anyone);
  await appendEvent(deps, auth, message(auth, roomId, 1, "secret plan"), anyone);

  const fields = {
    roomId: `room_${roomId}`,
    eventId: eventIdOf(1),
    type: "message.posted",
    seq: 1,
    durationMs: expect.any(Number),
    lockWaitMs: expect.any(Number),
  };
  expect(deps.logger.lines.filter((line) => String(line.msg).startsWith("room event"))).toEqual([
    expect.objectContaining({ msg: "room event appended", ...fields }),
    expect.objectContaining({ msg: "room event resend absorbed", ...fields }),
  ]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("secret plan");
});

// fails if: a failed write is not logged with the Room and the event, so nobody can trace it
it("a failed write is logged with room_id and event_id and the error goes up", async () => {
  const deps = makeTestDeps();
  const { auth, roomId } = await roomOfAda(deps);
  const client = await testWorker().db.$client.connect();
  try {
    await client.query(`
      create function reject_room_event() returns trigger language plpgsql as $$
      begin raise exception 'room_event rejected by the test'; end $$;
      create trigger reject_room_event before insert on room_event
      for each row execute function reject_room_event();
    `);

    await expect(appendEvent(deps, auth, message(auth, roomId, 1), anyone)).rejects.toThrow();

    expect(deps.logger.lines).toContainEqual(
      expect.objectContaining({ msg: "room event append failed", roomId: `room_${roomId}`, eventId: eventIdOf(1) }),
    );
    const read = await listRoomEvents(deps, auth, { roomId, limit: 100 });
    expect(read.ok && read.value).toEqual({ events: [], lastSeq: 0 });
  } finally {
    await client.query("drop trigger if exists reject_room_event on room_event");
    await client.query("drop function if exists reject_room_event()");
    client.release();
  }
});

// fails if: an event is announced inside its transaction, a failed transaction is announced, or a resend announces
// an event again (ADR-0005)
it("an event is announced only after its commit; a failed transaction and a resend announce nothing", async () => {
  const deps = makeTestDeps();
  const { auth, roomId } = await roomOfAda(deps);
  const announced: Array<{ notice: unknown; storedWhenPublished: boolean }> = [];
  // The barrier: the publish waits for a read from another connection, so the transaction cannot commit in the
  // meantime. Announced inside the transaction, the event is not visible yet; announced after, it is.
  const probed = {
    ...deps,
    redis: {
      ...deps.redis,
      async publish(channel: string, message: string) {
        const notice = parseRoomNotice(message);
        const read = await listRoomEvents(deps, auth, { roomId, limit: 10 });
        announced.push({
          notice,
          storedWhenPublished: read.ok && read.value.events.some((event) => event.seq === notice?.seq),
        });
        await deps.redis.publish(channel, message);
      },
    },
  };
  const heard: unknown[] = [];
  const leave = await deps.redis.subscribe(roomChannel(roomId), (raw) => heard.push(parseRoomNotice(raw)));

  // An author id that is not a UUID fails the insert after the seq was taken: the transaction rolls back.
  await expect(
    appendEvent(probed, auth, { ...message(auth, roomId, 1), author: { type: "user", id: "not-a-uuid" } }, anyone),
  ).rejects.toThrow();
  await appendEvent(probed, auth, message(auth, roomId, 2), anyone);
  await appendEvent(probed, auth, message(auth, roomId, 2), anyone);
  await appendEvent(probed, auth, message(auth, roomId, 3), anyone);

  expect(announced).toEqual([
    { notice: { roomId, seq: 1 }, storedWhenPublished: true },
    { notice: { roomId, seq: 2 }, storedWhenPublished: true },
  ]);
  await expect
    .poll(() => heard)
    .toEqual([
      { roomId, seq: 1 },
      { roomId, seq: 2 },
    ]);
  await leave();
});
