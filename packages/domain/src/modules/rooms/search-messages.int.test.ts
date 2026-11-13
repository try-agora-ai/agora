import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinWorkspace } from "../../testing/join-workspace.ts";
import { signIn } from "../../testing/sign-in.ts";
import { resolveViewer } from "../identity/index.ts";
import { createWorkspaceWithDefaultRoom, entryAccess } from "../library/index.ts";
import { addRoomMember } from "./add-room-member.ts";
import { createRoom } from "./create-room.ts";
import { postMessage } from "./post-message.ts";
import { removeRoomMember } from "./remove-room-member.ts";
import { searchMessages } from "./search-messages.ts";
import { searchWork } from "./search-work.ts";

// ADR-0118: the full-text search of messages, with its filters, over the Rooms the person reads in their workspace.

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

/** What a search finds, as "Room · author: snippet", sorted: the test clock gives every message the same time. */
async function found(deps: TestDeps, auth: AuthContext, query: string) {
  const hits = await searchMessages(deps, auth, { query, limit: 50 });
  return hits.map((hit) => `${hit.roomName} · ${hit.author.name}: ${hit.snippet}`).sort();
}

// fails if: a message of a Room the person is not in, of a Room they were removed from, or of another workspace is found
it("finds only messages of Rooms the person reads in their workspace", async () => {
  const deps = makeTestDeps();
  const ada = await founder(deps, "Ada", "Acme");
  const bea = await person(deps, "Bea", ada.workspaceId, "member");
  const olga = await person(deps, "Olga", ada.workspaceId, "owner");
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
  const zed = await founder(deps, "Zed", "Zeta");
  await post(deps, zed, await room(deps, zed, "Launch at Zeta"), "Our launch is secret");

  expect(await found(deps, ada, "launch")).toEqual([
    "Launch budget · Ada: The launch costs 40k",
    "Product launch · Ada: The launch is on Friday",
  ]);
  expect(await found(deps, bea, "launch")).toEqual(["Product launch · Ada: The launch is on Friday"]);
  // An Owner who is not in a Room does not search it (#651).
  expect(await found(deps, olga, "launch")).toEqual([]);
  expect(await found(deps, zed, "launch")).toEqual(["Launch at Zeta · Zed: Our launch is secret"]);

  const removed = await removeRoomMember(deps, ada, { roomId: launch, eventId: nextEventId(), userId: bea.userId });
  expect(removed.ok).toBe(true);
  expect(await found(deps, bea, "launch")).toEqual([]);
});

// fails if: the words are matched as substrings, the last word is not searched as a beginning, or the syntax breaks
it("matches whole words and the beginning of the last one, with the syntax of a web search", async () => {
  const deps = makeTestDeps();
  const ada = await founder(deps, "Ada", "Acme");
  const launch = await room(deps, ada, "Product launch");
  await post(deps, ada, launch, "The launch is on Friday");
  await post(deps, ada, launch, "Relaunching the old page");
  await post(deps, ada, launch, "Budget draft for the launch");

  expect(await found(deps, ada, "launc")).toEqual([
    "Product launch · Ada: Budget draft for the launch",
    "Product launch · Ada: The launch is on Friday",
  ]);
  expect(await found(deps, ada, "launch -draft")).toEqual(["Product launch · Ada: The launch is on Friday"]);
  expect(await found(deps, ada, '"on friday"')).toEqual(["Product launch · Ada: The launch is on Friday"]);
  expect(await found(deps, ada, "friday or page")).toEqual([
    "Product launch · Ada: Relaunching the old page",
    "Product launch · Ada: The launch is on Friday",
  ]);
  // Syntax that would break `to_tsquery` is only text here.
  expect(await found(deps, ada, "launch & | ! ( :*")).toEqual([
    "Product launch · Ada: Budget draft for the launch",
    "Product launch · Ada: The launch is on Friday",
  ]);
});

// fails if: a filter is ignored, or a name that matches nobody finds everything
it("narrows by who wrote, by Room, by author type and by day", async () => {
  const deps = makeTestDeps();
  const ada = await founder(deps, "Ada", "Acme");
  const bea = await person(deps, "Bea Lima", ada.workspaceId, "member");
  const launch = await room(deps, ada, "Product launch");
  const weekly = await room(deps, ada, "Weekly sync");
  for (const roomId of [launch, weekly]) {
    const added = await addRoomMember(deps, ada, { roomId, eventId: nextEventId(), userId: bea.userId }, entryAccess);
    expect(added.ok).toBe(true);
  }
  await post(deps, ada, launch, "Plan for the launch");
  await post(deps, bea, launch, "Plan approved");
  await post(deps, bea, weekly, "Plan of the week");

  expect(await found(deps, ada, "plan from:bea")).toEqual([
    "Product launch · Bea Lima: Plan approved",
    "Weekly sync · Bea Lima: Plan of the week",
  ]);
  expect(await found(deps, ada, 'plan from:"bea lima" in:#weekly')).toEqual([
    "Weekly sync · Bea Lima: Plan of the week",
  ]);
  expect(await found(deps, ada, "from:lima in:launch")).toEqual(["Product launch · Bea Lima: Plan approved"]);
  expect(await found(deps, ada, "plan from:nobody")).toEqual([]);
  expect(await found(deps, ada, "plan in:nowhere")).toEqual([]);
  expect(await found(deps, ada, "plan is:agent")).toEqual([]);
  expect((await found(deps, ada, "plan is:person")).length).toBe(3);
  // The test clock puts every message on 2026-01-01.
  expect((await found(deps, ada, "plan on:2026-01-01")).length).toBe(3);
  expect(await found(deps, ada, "plan after:2026-01-02")).toEqual([]);
  expect(await found(deps, ada, "plan before:2026-01-01")).toEqual([]);
});

// fails if: Work's search stops using the full-text search, or its filters, for the messages
it("Work's search finds messages by the beginning of a word and with filters", async () => {
  const deps = makeTestDeps();
  const ada = await founder(deps, "Ada", "Acme");
  const launch = await room(deps, ada, "Product launch");
  await post(deps, ada, launch, "Quarterly numbers are in");

  const typing = await searchWork(deps, ada, { query: "quarter" });
  expect(typing.messages.map((message) => message.snippet)).toEqual(["Quarterly numbers are in"]);
  const filtered = await searchWork(deps, ada, { query: "in:product numbers" });
  expect(filtered).toMatchObject({ rooms: [], messages: [{ snippet: "Quarterly numbers are in" }] });
});
