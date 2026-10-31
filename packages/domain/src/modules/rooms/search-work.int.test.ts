import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinWorkspace } from "../../testing/join-workspace.ts";
import { signIn } from "../../testing/sign-in.ts";
import { resolveViewer } from "../identity/index.ts";
import { entryAccess } from "../library/index.ts";
import { addRoomMember } from "./add-room-member.ts";
import { createRoom } from "./create-room.ts";
import { createWorkspaceWithDefaultRoom } from "./create-workspace-with-default-room.ts";
import { postMessage } from "./post-message.ts";
import { removeRoomMember } from "./remove-room-member.ts";
import { searchWork } from "./search-work.ts";

// #651: the search of Work finds the person's Rooms by name and the messages of the Rooms they read, in their
// workspace only.

type TestDeps = ReturnType<typeof makeTestDeps>;

async function authOf(deps: TestDeps, session: Headers): Promise<AuthContext> {
  const auth = (await resolveViewer(deps, session))?.auth;
  if (!auth) throw new Error("the person must act in a workspace");
  return auth;
}

async function founder(deps: TestDeps, name: string, workspaceName: string) {
  const lower = name.toLowerCase();
  const session = await signIn(deps, "google", { subject: `google-${lower}`, email: `${lower}@acme.test`, name });
  const viewer = await resolveViewer(deps, session);
  if (!viewer) throw new Error("no viewer after signing in");
  const workspace = await createWorkspaceWithDefaultRoom(deps, viewer, { name: workspaceName });
  if (!workspace.ok) throw new Error(workspace.error.code);
  return authOf(deps, session);
}

async function person(deps: TestDeps, name: string, workspaceId: string, role: "owner" | "member") {
  const lower = name.toLowerCase();
  const session = await signIn(deps, "google", { subject: `google-${lower}`, email: `${lower}@acme.test`, name });
  await joinWorkspace(deps, session, workspaceId, role);
  return authOf(deps, session);
}

let eventCounter = 0;
const nextEventId = () => {
  eventCounter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${eventCounter.toString().padStart(12, "0")}`;
};

async function room(deps: TestDeps, auth: AuthContext, name: string) {
  const created = await createRoom(deps, auth, { name });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function post(deps: TestDeps, auth: AuthContext, roomId: string, text: string) {
  const posted = await postMessage(deps, auth, { roomId, eventId: nextEventId(), text });
  if (!posted.ok) throw new Error(posted.error.code);
}

/**
 * What a search shows, by name: the Rooms, and each message as "Room · author: snippet". The messages are sorted here:
 * the test clock is fixed, so they all have the same time and their order says nothing.
 */
async function found(deps: TestDeps, auth: AuthContext, query: string) {
  const result = await searchWork(deps, auth, { query });
  return {
    rooms: result.rooms.map((listed) => listed.name),
    messages: result.messages
      .map((message) => `${message.roomName} · ${message.author.name}: ${message.snippet}`)
      .sort(),
  };
}

// fails if: the search returns a Room or a message of a Room the person is not in, or of another workspace
it("finds the person's Rooms and the messages they read, never another Room's nor another workspace's", async () => {
  const deps = makeTestDeps();
  const ada = await founder(deps, "Ada", "Acme");
  const bea = await person(deps, "Bea", ada.workspaceId, "member");
  const launch = await room(deps, ada, "Product launch");
  const secret = await room(deps, ada, "Launch budget");
  await post(deps, ada, launch, "The launch is on Friday");
  await post(deps, ada, secret, "The launch costs 40k");
  const added = await addRoomMember(
    deps,
    ada,
    { roomId: launch, eventId: nextEventId(), userId: bea.userId },
    entryAccess,
  );
  expect(added.ok).toBe(true);
  // Another workspace, with a Room and a message that match too.
  const zed = await founder(deps, "Zed", "Zeta");
  const zeta = await room(deps, zed, "Launch at Zeta");
  await post(deps, zed, zeta, "Our launch is secret");

  expect(await found(deps, ada, "launch")).toEqual({
    rooms: ["Launch budget", "Product launch"],
    messages: ["Launch budget · Ada: The launch costs 40k", "Product launch · Ada: The launch is on Friday"],
  });
  expect(await found(deps, bea, "launch")).toEqual({
    rooms: ["Product launch"],
    messages: ["Product launch · Ada: The launch is on Friday"],
  });
  expect(await found(deps, zed, "launch")).toEqual({
    rooms: ["Launch at Zeta"],
    messages: ["Launch at Zeta · Zed: Our launch is secret"],
  });
});

// fails if: a person taken out of a Room, or an Owner who is not in it, finds what it holds
it("a person removed from a Room, and an Owner not in it, find nothing of it", async () => {
  const deps = makeTestDeps();
  const ada = await founder(deps, "Ada", "Acme");
  const bea = await person(deps, "Bea", ada.workspaceId, "member");
  const olga = await person(deps, "Olga", ada.workspaceId, "owner");
  const launch = await room(deps, ada, "Product launch");
  const added = await addRoomMember(
    deps,
    ada,
    { roomId: launch, eventId: nextEventId(), userId: bea.userId },
    entryAccess,
  );
  expect(added.ok).toBe(true);
  await post(deps, bea, launch, "Launch checklist is ready");
  expect((await found(deps, bea, "checklist")).messages).toEqual(["Product launch · Bea: Launch checklist is ready"]);

  const removed = await removeRoomMember(deps, ada, { roomId: launch, eventId: nextEventId(), userId: bea.userId });
  expect(removed.ok).toBe(true);

  expect(await found(deps, bea, "launch")).toEqual({ rooms: [], messages: [] });
  expect(await found(deps, olga, "launch")).toEqual({ rooms: [], messages: [] });
});

// fails if: the characters of a LIKE pattern in the query match more than themselves
it("a query with % or _ matches only those characters", async () => {
  const deps = makeTestDeps();
  const ada = await founder(deps, "Ada", "Acme");
  const launch = await room(deps, ada, "Product launch");
  await post(deps, ada, launch, "Growth was 40% this month");
  await post(deps, ada, launch, "Nothing to see");

  expect((await found(deps, ada, "%")).messages).toEqual(["Product launch · Ada: Growth was 40% this month"]);
  expect(await found(deps, ada, "_")).toEqual({ rooms: [], messages: [] });
});

// fails if: a long message comes whole instead of the part around the match
it("a long message comes as the part around what matched", async () => {
  const deps = makeTestDeps();
  const ada = await founder(deps, "Ada", "Acme");
  const launch = await room(deps, ada, "Product launch");
  await post(deps, ada, launch, `${"a".repeat(200)} needle ${"b".repeat(200)}`);

  expect((await found(deps, ada, "needle")).messages).toEqual([
    `Product launch · Ada: …${"a".repeat(59)} needle ${"b".repeat(59)}…`,
  ]);
});
