import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinRoom, leaveRoom } from "../../testing/join-room.ts";
import { joinWorkspace } from "../../testing/join-workspace.ts";
import { signIn } from "../../testing/sign-in.ts";
import { createWorkspace, resolveViewer } from "../identity/index.ts";
import { appendEvent } from "./append-event.ts";
import { createRoom } from "./create-room.ts";
import { followRoom } from "./follow-room.ts";
import { postMessage } from "./post-message.ts";
import { removeRoomMember } from "./remove-room-member.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

async function authOf(deps: TestDeps, session: Headers) {
  const auth = (await resolveViewer(deps, session))?.auth;
  if (!auth) throw new Error("the person must act in a workspace");
  return auth;
}

/** Ada's Room, with Bea as an active member of it. */
async function roomWithBea(deps: TestDeps) {
  const adaSession = await signIn(deps, "google", { subject: "google-ada", email: "ada@acme.test", name: "Ada" });
  const viewer = await resolveViewer(deps, adaSession);
  if (!viewer) throw new Error("no viewer after signing in");
  const workspace = await createWorkspace(deps, viewer, adaSession, { name: "Acme" });
  if (!workspace.ok) throw new Error(workspace.error.code);
  const ada = await authOf(deps, adaSession);
  const room = await createRoom(deps, ada, { name: "Product launch" });
  if (!room.ok) throw new Error(room.error.code);
  const beaSession = await signIn(deps, "google", { subject: "google-bea", email: "bea@acme.test", name: "Bea" });
  await joinWorkspace(deps, beaSession, ada.workspaceId, "member");
  await joinRoom(deps, beaSession, room.value.id);
  return { ada, adaSession, bea: await authOf(deps, beaSession), beaSession, roomId: room.value.id };
}

const eventIdOf = (n: number) => `0199e5c2-7f3a-7b4c-8d5e-${n.toString().padStart(12, "0")}`;

// fails if: a replay longer than one page checks membership only once, so a person removed while it runs still
// receives what was written after the removal
it("a member removed during a long replay receives nothing after the page in which they were removed", async () => {
  const deps = makeTestDeps();
  const { ada, bea, beaSession, roomId } = await roomWithBea(deps);
  const write = async (n: number) => {
    const appended = await appendEvent(deps, ada, {
      roomId,
      eventId: eventIdOf(n),
      type: "message.posted",
      author: { type: "user", id: ada.userId },
      payload: { text: `message ${n}` },
    });
    if (!appended.ok) throw new Error(appended.error.code);
  };
  for (let n = 1; n <= 200; n += 1) await write(n);

  const follow = await followRoom(deps, bea, { roomId, lastSeenSeq: 0 });
  if (!follow.ok) throw new Error(follow.error.code);
  const delivered: number[] = [];
  const ended = Promise.withResolvers<string>();
  follow.value.start({
    async deliver(_roomId, events) {
      if (delivered.length === 0) {
        // Bea leaves while the first page is on its way, and the Room goes on without her.
        await leaveRoom(deps, beaSession, roomId);
        await write(201);
        await write(202);
      }
      delivered.push(...events.map((event) => event.seq));
    },
    async end(_roomId, reason) {
      ended.resolve(reason);
    },
    fail(_roomId, error) {
      ended.reject(error);
    },
  });

  expect(await ended.promise).toBe("not_a_member");
  expect(delivered).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
  await follow.value.stop();
});

// fails if: removing a member does not end their follow, so the next event of the Room still reaches them
it("a member removed by an admin stops receiving at once: their follow ends and the next message is not delivered", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await roomWithBea(deps);
  const follow = await followRoom(deps, bea, { roomId });
  if (!follow.ok) throw new Error(follow.error.code);
  const delivered: string[] = [];
  const ended = Promise.withResolvers<string>();
  follow.value.start({
    async deliver(_roomId, events) {
      delivered.push(...events.map((event) => event.type));
    },
    async end(_roomId, reason) {
      ended.resolve(reason);
    },
    fail(_roomId, error) {
      ended.reject(error);
    },
  });

  const removed = await removeRoomMember(deps, ada, { roomId, eventId: eventIdOf(1), userId: bea.userId });
  expect(removed.ok).toBe(true);
  expect(await ended.promise).toBe("not_a_member");
  const posted = await postMessage(deps, ada, { roomId, eventId: eventIdOf(2), text: "after Bea left" });
  expect(posted.ok).toBe(true);

  expect(delivered).toEqual([]);
  await follow.value.stop();
});
