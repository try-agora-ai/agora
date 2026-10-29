import { MeResponse, Problem, RealtimePresence, RealtimeTyping } from "@agora/contracts";
import { createRoomReaders } from "@agora/domain";
import { makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";
import { openSse, type SseFrame } from "../testing/read-sse.ts";
import { acmeRoom, beaIn, carl, post, seqsAndTexts, stream } from "../testing/realtime-scenario.ts";

const ADA_TAB = "0199e5c2-7f3a-7b4c-8d5e-00000000000a";
const BEA_TAB = "0199e5c2-7f3a-7b4c-8d5e-00000000000b";

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });

// fails if: a replacement omits the empty typing snapshot after typing expires during the overlap
it("ready replaces expired typing with a complete live snapshot during rotation", async () => {
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => new Date(now) } });
  const app = createApp(deps);
  const rotating = createApp(deps, { realtime: { maxStreamMs: 50 } });
  const { session, workspace, room } = await acmeRoom(app, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);
  const ada = await userIdOf(app, session);
  const bea = await userIdOf(app, beaSession);
  expect(
    (
      await app.request("/realtime/typing", {
        method: "POST",
        headers: json(beaSession),
        body: JSON.stringify({ roomId: room.id, typing: true }),
      })
    ).status,
  ).toBe(204);
  const old = openSse(await stream(rotating, session, `room=${room.id}&stream=${ADA_TAB}`));
  let replacement: ReturnType<typeof openSse> | undefined;
  try {
    const initial = (await old.events(1))[0];
    let warning: SseFrame | undefined;
    do {
      warning = (await old.events(1))[0];
    } while (warning?.event !== "reconnect");
    now += 6_000;
    replacement = openSse(await stream(app, session, `room=${room.id}&stream=${BEA_TAB}`));
    const ready = (await replacement.events(1))[0];
    expect(JSON.parse(ready?.data ?? "")).toEqual({
      rooms: [{ roomId: room.id, lastSeq: 0 }],
      live: [{ roomId: room.id, present: [ada], typing: [] }],
    });
    expect(JSON.parse(initial?.data ?? "").live).toEqual([
      { roomId: room.id, present: [ada], typing: [{ type: "user", id: bea }] },
    ]);
  } finally {
    await replacement?.close();
    await old.close();
  }
});

/** The people of a `room.presence` frame, checking that it is ephemeral (no id) and of the expected Room. */
function presentIn(frame: SseFrame | undefined, roomId: string): string[] {
  expect(frame?.event).toBe("room.presence");
  expect(frame?.id).toBeUndefined();
  const data = RealtimePresence.parse(JSON.parse(frame?.data ?? ""));
  expect(data.roomId).toBe(roomId);
  return data.present;
}

/** The public id of the person a session belongs to, read from `GET /me`. */
async function userIdOf(app: ReturnType<typeof createApp>, session: Headers): Promise<string> {
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return me.user.id;
}

// fails if: a person who opens the Room does not show as online to the others within 2 seconds, or stays online
// after closing their last tab
it("opening the Room makes the person online for the others within 2 seconds, and closing the tab takes them offline", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session: adaSession, workspace, room } = await acmeRoom(app, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);
  const [ada, bea] = [await userIdOf(app, adaSession), await userIdOf(app, beaSession)];
  const beaSse = openSse(await stream(app, beaSession, `room=${room.id}&stream=${BEA_TAB}`));
  const [, own] = await beaSse.events(2);
  expect(presentIn(own, room.id)).toEqual([bea]);

  const adaSse = openSse(await stream(app, adaSession, `room=${room.id}&stream=${ADA_TAB}`));
  const [joined] = await beaSse.events(1, 2_000);
  expect(presentIn(joined, room.id)).toEqual([ada, bea].sort());
  await adaSse.close();
  const [left] = await beaSse.events(1, 2_000);
  expect(presentIn(left, room.id)).toEqual([bea]);
  await beaSse.close();
});

// fails if: a network drop (no heartbeat, no clean close) keeps the person online forever
it("without a heartbeat the person goes offline for the others once the presence expires", async () => {
  let now = new Date("2026-01-01T00:00:00.000Z").getTime();
  const deps = makeTestDeps({ clock: { now: () => new Date(now) } });
  const app = createApp(deps, { realtime: { liveCheckMs: 50 } });
  const { session: adaSession, workspace, room } = await acmeRoom(app, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);
  const bea = await userIdOf(app, beaSession);
  const beaSse = openSse(await stream(app, beaSession, `room=${room.id}&stream=${BEA_TAB}`));
  await beaSse.events(2);
  const adaSse = openSse(await stream(app, adaSession, `room=${room.id}&stream=${ADA_TAB}`));
  await beaSse.events(1);

  // Bea's tab keeps beating; Ada's network is gone, so hers does not.
  now += 30_000;
  const beat = await app.request("/realtime/heartbeat", {
    method: "POST",
    headers: json(beaSession),
    body: JSON.stringify({ streamId: BEA_TAB, rooms: [room.id] }),
  });
  expect(beat.status).toBe(204);
  now += 16_000;

  const [expired] = await beaSse.events(1, 2_000);
  expect(presentIn(expired, room.id)).toEqual([bea]);
  await adaSse.close();
  await beaSse.close();
});

// fails if: the heartbeat of a closed stream answers success, so the client never learns it must open a new one, or
// it brings the person back to the others (ADR-0025)
it("the heartbeat of a stream that is closed gets 404 and the person stays offline for the others", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps, { realtime: { liveCheckMs: 50 } });
  const { session: adaSession, workspace, room } = await acmeRoom(app, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);
  const bea = await userIdOf(app, beaSession);
  const beaSse = openSse(await stream(app, beaSession, `room=${room.id}&stream=${BEA_TAB}`));
  await beaSse.events(2);
  const adaSse = openSse(await stream(app, adaSession, `room=${room.id}&stream=${ADA_TAB}`));
  await beaSse.events(1);
  await adaSse.close();
  const [left] = await beaSse.events(1, 2_000);
  expect(presentIn(left, room.id)).toEqual([bea]);

  const beat = await app.request("/realtime/heartbeat", {
    method: "POST",
    headers: json(adaSession),
    body: JSON.stringify({ streamId: ADA_TAB, rooms: [room.id] }),
  });

  await expectJson(beat, 404, Problem);
  // The stream checks the live state every 50 ms: Ada coming back would arrive as an event and fail here.
  expect(await beaSse.ended(300)).toBe(false);
  await beaSse.close();
});

// fails if: the typing signal does not reach the other members, or a non-member's signal is accepted
it("a member's typing reaches the others as an ephemeral event, and a non-member's typing and heartbeat get 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session: adaSession, workspace, room } = await acmeRoom(app, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);
  const ada = await userIdOf(app, adaSession);
  const beaSse = openSse(await stream(app, beaSession, `room=${room.id}`));
  await beaSse.events(1);

  const typing = await app.request("/realtime/typing", {
    method: "POST",
    headers: json(adaSession),
    body: JSON.stringify({ roomId: room.id, typing: true }),
  });
  expect(typing.status).toBe(204);
  const [frame] = await beaSse.events(1, 2_000);
  expect(frame?.event).toBe("room.typing");
  expect(frame?.id).toBeUndefined();
  expect(RealtimeTyping.parse(JSON.parse(frame?.data ?? ""))).toEqual({
    roomId: room.id,
    typing: [{ type: "user", id: ada }],
  });

  const { session: carlSession } = await acmeRoom(app, deps, carl, "Globex");
  const refused = await app.request("/realtime/typing", {
    method: "POST",
    headers: json(carlSession),
    body: JSON.stringify({ roomId: room.id, typing: true }),
  });
  await expectJson(refused, 404, Problem);
  const beat = await app.request("/realtime/heartbeat", {
    method: "POST",
    headers: json(carlSession),
    body: JSON.stringify({ streamId: ADA_TAB, rooms: [room.id] }),
  });
  await expectJson(beat, 404, Problem);
  await beaSse.close();
});

// fails if: the heartbeat or the typing signal can be sent without a session
it("the heartbeat and the typing signal without a session get 401", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { room } = await acmeRoom(app, deps);

  const beat = await app.request("/realtime/heartbeat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ streamId: ADA_TAB, rooms: [room.id] }),
  });
  const typing = await app.request("/realtime/typing", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ roomId: room.id, typing: true }),
  });

  await expectJson(beat, 401, Problem);
  await expectJson(typing, 401, Problem);
});

// fails if: rotation assumes compatibility presence precedes reconnect, loses messages, or removes overlapping presence
it.each(["unblocked", "delayed compatibility presence"])(
  "planned rotation delivers through the overlap and never removes the person from the other stream (%s)",
  async (schedule) => {
    const deps = makeTestDeps();
    const app = createApp(deps);
    const releasePresence = Promise.withResolvers<void>();
    let liveReads = 0;
    const rotatingApp = createApp(
      {
        ...deps,
        // Isolate the forced schedule; the unblocked rotation also exercises the shared reader (#517).
        roomReaders: schedule === "unblocked" ? deps.roomReaders : createRoomReaders(),
        redis: {
          ...deps.redis,
          async readExpiringSets(keys, nowMs) {
            // The first read supplies ready; the second supplies the compatibility frame (ADR-0005).
            // Delay only that frame until the lifetime warning has reached the client; all I/O remains real.
            if (++liveReads === 2 && schedule === "delayed compatibility presence") await releasePresence.promise;
            return deps.redis.readExpiringSets(keys, nowMs);
          },
        },
      },
      { realtime: { maxStreamMs: 50 } },
    );
    const { session, workspace, room } = await acmeRoom(app, deps);
    const beaSession = await beaIn(deps, workspace.id, room.id, true);
    const [ada, bea] = [await userIdOf(app, session), await userIdOf(app, beaSession)];
    const observer = openSse(await stream(app, beaSession, `room=${room.id}&stream=${BEA_TAB}`));
    await observer.events(2);
    const old = openSse(await stream(rotatingApp, session, `room=${room.id}:0&stream=${ADA_TAB}`));
    let next: ReturnType<typeof openSse> | undefined;
    try {
      const opening = await old.events(2);
      releasePresence.resolve();
      opening.push(...(await old.events(1)));
      // ADR-0005 promises both frames, without ordering compatibility presence against the lifetime timer.
      // Check every opening frame: consuming two blindly can already consume reconnect (#582).
      expect(opening[0]).toEqual({
        event: "ready",
        data: JSON.stringify({
          rooms: [{ roomId: room.id, lastSeq: 0 }],
          live: [{ roomId: room.id, present: [ada, bea].sort(), typing: [] }],
        }),
      });
      expect(
        opening
          .slice(1)
          .map((frame) => frame.event)
          .sort(),
      ).toEqual(["reconnect", "room.presence"]);
      expect(
        presentIn(
          opening.find((frame) => frame.event === "room.presence"),
          room.id,
        ),
      ).toEqual([ada, bea].sort());
      expect(opening.find((frame) => frame.event === "reconnect")).toEqual({
        event: "reconnect",
        data: '{"reason":"lifetime"}',
      });
      if (schedule === "delayed compatibility presence") {
        expect(opening.map((frame) => frame.event)).toEqual(["ready", "reconnect", "room.presence"]);
      }
      expect(presentIn((await observer.events(1))[0], room.id)).toEqual([ada, bea].sort());
      await post(app, session, room.id, 1);
      await expect(old.events(1)).resolves.toEqual([
        expect.objectContaining({ event: "room.event", id: "1", data: expect.stringContaining('"text":"message 1"') }),
      ]);
      next = openSse(await stream(app, session, `room=${room.id}:0&stream=0199e5c2-7f3a-7b4c-8d5e-00000000000c`));
      const replay = await next.events(3);
      expect(replay[0]?.event).toBe("ready");
      expect(seqsAndTexts(replay.filter((f) => f.event === "room.event"))).toEqual([[1, "message 1"]]);
      await old.close();
      await post(app, session, room.id, 2);
      expect(seqsAndTexts(await next.events(1))).toEqual([[2, "message 2"]]);
      // Both message frames form a barrier; a presence flicker would arrive among them and fail this assertion.
      expect(seqsAndTexts(await observer.events(2))).toEqual([
        [1, "message 1"],
        [2, "message 2"],
      ]);
      await expect
        .poll(() =>
          deps.logger.lines.some((line) => line.msg === "realtime stream closed" && line.reason === "handoff"),
        )
        .toBe(true);
      await next.close();
      expect(presentIn((await observer.events(1))[0], room.id)).toEqual([bea]);
      await observer.close();
    } finally {
      releasePresence.resolve();
      await next?.close();
      await old.close();
      await observer.close();
    }
  },
);
