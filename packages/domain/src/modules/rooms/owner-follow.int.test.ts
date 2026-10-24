import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinWorkspace } from "../../testing/join-workspace.ts";
import { signIn } from "../../testing/sign-in.ts";
import { resolveViewer } from "../identity/index.ts";
import { changeWorkspaceRole } from "../library/index.ts";
import { createRoom } from "./create-room.ts";
import { createWorkspaceWithDefaultRoom } from "./create-workspace-with-default-room.ts";
import { followRoom, type RoomFollow } from "./follow-room.ts";
import { listAccessLog } from "./list-access-log.ts";
import { postMessage } from "./post-message.ts";
import type { RoomEvent } from "./room-event.ts";
import { readRoomLiveState, renewPresence, signalTyping } from "./room-live.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const STREAM = "0199e5c2-7f3a-7b4c-8d5e-000000000001";

async function authOf(deps: TestDeps, session: Headers): Promise<AuthContext> {
  const auth = (await resolveViewer(deps, session))?.auth;
  if (!auth) throw new Error("the person must act in a workspace");
  return auth;
}

/** Ada's Room, and Olga, another Owner of the workspace, who is not in it. */
async function scenario(deps: TestDeps) {
  const adaSession = await signIn(deps, "google", { subject: "google-ada", email: "ada@acme.test", name: "Ada" });
  const viewer = await resolveViewer(deps, adaSession);
  if (!viewer) throw new Error("no viewer after signing in");
  const workspace = await createWorkspaceWithDefaultRoom(deps, viewer, { name: "Acme" });
  if (!workspace.ok) throw new Error(workspace.error.code);
  const ada = await authOf(deps, adaSession);
  const room = await createRoom(deps, ada, { name: "Product launch" });
  if (!room.ok) throw new Error(room.error.code);
  const olgaSession = await signIn(deps, "google", { subject: "google-olga", email: "olga@acme.test", name: "Olga" });
  await joinWorkspace(deps, olgaSession, ada.workspaceId, "owner");
  return { ada, olga: await authOf(deps, olgaSession), roomId: room.value.id };
}

/** Resolves with what `pick` returns once it returns something; fails after a few seconds. */
function eventually<T>(pick: () => T | undefined): Promise<T> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      const value = pick();
      if (value !== undefined) {
        clearInterval(timer);
        resolve(value);
      } else if (Date.now() - startedAt > 3_000) {
        clearInterval(timer);
        reject(new Error("never happened"));
      }
    }, 10);
  });
}

/** Starts the follow, recording what it delivers and why it ended. */
function record(follow: RoomFollow) {
  const delivered: RoomEvent[] = [];
  const ended: string[] = [];
  follow.start({
    async deliver(_roomId, events) {
      delivered.push(...events);
    },
    async end(_roomId, reason) {
      ended.push(reason);
    },
    fail(_roomId, error) {
      throw error;
    },
  });
  return { delivered, ended };
}

async function open(deps: TestDeps, auth: AuthContext, roomId: string) {
  const follow = await followRoom(deps, auth, { roomId, streamId: STREAM });
  if (!follow.ok) throw new Error(follow.error.code);
  return follow.value;
}

// fails if: an Owner reading a Room misses its new messages, shows in its presence, or their heartbeat is refused
// (the client would open a new stream again and again)
it("an Owner following a Room they are not in receives new messages and stays out of its presence", async () => {
  const deps = makeTestDeps();
  const { ada, olga, roomId } = await scenario(deps);
  const follow = await open(deps, olga, roomId);
  // Before the follow reads anything: the stream never made the Owner present, not even for a moment.
  expect((await readRoomLiveState(deps, roomId)).present).toEqual([]);
  const seen = record(follow);

  const posted = await postMessage(deps, ada, {
    roomId,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000101",
    text: "Launch is on Friday",
  });
  expect(posted.ok).toBe(true);

  const texts = await eventually(() =>
    seen.delivered.length > 0
      ? seen.delivered.map((event) => (event.type === "message.posted" ? event.payload.text : event.type))
      : undefined,
  );
  expect(texts).toEqual(["Launch is on Friday"]);
  expect((await readRoomLiveState(deps, roomId)).present).toEqual([]);
  expect((await renewPresence(deps, olga, { streamId: STREAM, roomIds: [roomId] })).ok).toBe(true);
  expect((await readRoomLiveState(deps, roomId)).present).toEqual([]);
  await follow.stop();
});

// fails if: an Owner opens a stream of a Room they are not in, without first reading its history, and nothing is
// recorded in the log of audit
it("an Owner who opens a stream of a Room they are not in records one owner.room_opened entry", async () => {
  const deps = makeTestDeps();
  const { ada, olga, roomId } = await scenario(deps);

  const follow = await open(deps, olga, roomId);
  await follow.stop();

  const log = await listAccessLog(deps, olga, {});
  expect(log.ok ? log.value.entries.map((entry) => [entry.ownerName, entry.roomId]) : log.error.code).toEqual([
    ["Olga", roomId],
  ]);
  // A member following the Room records nothing.
  const followed = await open(deps, ada, roomId);
  await followed.stop();
  const after = await listAccessLog(deps, olga, {});
  expect(after.ok ? after.value.entries.length : after.error.code).toBe(1);
});

// fails if: an Owner who only reads a Room shows in its "typing"
it("an Owner reading a Room cannot signal typing in it", async () => {
  const deps = makeTestDeps();
  const { olga, roomId } = await scenario(deps);

  const signaled = await signalTyping(deps, olga, { roomId, typing: true });

  expect(signaled.ok ? "ok" : signaled.error.code).toBe("room_not_found");
  expect((await readRoomLiveState(deps, roomId)).typing).toEqual([]);
});

// fails if: an Owner demoted with the stream open goes on reading until something is posted, or at all
it("an Owner demoted while following a Room is cut off on the next check, without anything posted", async () => {
  const deps = makeTestDeps();
  const { ada, olga, roomId } = await scenario(deps);
  const follow = await open(deps, olga, roomId);
  const seen = record(follow);

  const demoted = await changeWorkspaceRole(deps, ada, { userId: olga.userId, role: "member" });
  expect(demoted.ok).toBe(true);
  follow.checkLive();

  expect(await eventually(() => (seen.ended.length > 0 ? seen.ended : undefined))).toEqual(["not_a_member"]);
  await postMessage(deps, ada, { roomId, eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000102", text: "After" });
  expect(seen.delivered).toEqual([]);
  await follow.stop();
});
