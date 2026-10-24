import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { archiveAgent, createAgent, restoreAgent } from "../agents/index.ts";
import { entryAccess } from "../library/index.ts";
import { addRoomAgent } from "./add-room-agent.ts";
import { addRoomMember } from "./add-room-member.ts";
import { createRoom } from "./create-room.ts";
import { followMentions } from "./follow-mentions.ts";
import { getRoom } from "./get-room.ts";
import { joinRoom } from "./join-room.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { listRooms } from "./list-rooms.ts";
import { markRoomRead } from "./mark-room-read.ts";
import { postMessage } from "./post-message.ts";
import { removeRoomAgent } from "./remove-room-agent.ts";
import { removeRoomMember } from "./remove-room-member.ts";
import type { Mention } from "./room-event.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

let eventCounter = 0;
const nextEventId = () => {
  eventCounter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${eventCounter.toString().padStart(12, "0")}`;
};

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const maya = { subject: "google-maya", email: "maya@acme.test", name: "Maya" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const zed = { subject: "google-zed", email: "zed@other.test", name: "Zed" };
const olga = { subject: "google-olga", email: "olga@acme.test", name: "Olga" };

async function agentOf(deps: TestDeps, auth: AuthContext, name: string): Promise<string> {
  const created = await createAgent(deps, auth, {
    name,
    description: "",
    instructions: "Be brief.",
    model: "test-small",
  });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function roomOf(deps: TestDeps, auth: AuthContext, name = "Launch"): Promise<string> {
  const room = await createRoom(deps, auth, { name });
  if (!room.ok) throw new Error(room.error.code);
  return room.value.id;
}

const eventsOf = async (deps: TestDeps, auth: AuthContext, roomId: string) => {
  const page = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events;
};

// fails if: a mention of an agent that is not in the Room is stored, or anything of the message is written
it("a mention of an agent that is not in the Room is refused and nothing is written", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const roomId = await roomOf(deps, owner.auth);
  const atlas = await agentOf(deps, owner.auth, "Atlas");

  const result = await postMessage(deps, owner.auth, {
    roomId,
    eventId: nextEventId(),
    text: "@Atlas sum it up",
    mentions: [{ type: "agent", id: atlas }],
    mentionSpans: [{ start: 0, end: 6, type: "agent", id: atlas }],
  });

  expect(result).toEqual({
    ok: false,
    error: { code: "mention_not_available", mention: { type: "agent", id: atlas } },
  });
  expect(await eventsOf(deps, owner.auth, roomId)).toEqual([]);
});

/** Ada's Room with Maya and Bea in it, and Atlas and Nova added to it. */
async function scenario(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const roomId = await roomOf(deps, owner.auth);
  const people = [];
  for (const account of [maya, bea]) {
    const person = await personIn(deps, owner.auth.workspaceId, account, "member");
    const added = await addRoomMember(
      deps,
      owner.auth,
      { roomId, eventId: nextEventId(), userId: person.auth.userId },
      entryAccess,
    );
    if (!added.ok) throw new Error(added.error.code);
    people.push(person.auth);
  }
  const agents = [];
  for (const name of ["Atlas", "Nova"]) {
    const agentId = await agentOf(deps, owner.auth, name);
    const added = await addRoomAgent(deps, owner.auth, { roomId, eventId: nextEventId(), agentId });
    if (!added.ok) throw new Error(added.error.code);
    agents.push(agentId);
  }
  const [mayaAuth, beaAuth] = people;
  const [atlas, nova] = agents;
  if (!mayaAuth || !beaAuth || !atlas || !nova) throw new Error("scenario incomplete");
  return { ada: owner.auth, maya: mayaAuth, bea: beaAuth, roomId, atlas, nova };
}

/** A message whose mentions sit one after another at the start of the text, as "@a @b rest". */
function post(deps: TestDeps, auth: AuthContext, roomId: string, mentions: Mention[], eventId = nextEventId()) {
  let text = "";
  const mentionSpans = mentions.map((mention, index) => {
    const label = `@m${index}`;
    const start = text.length;
    text += `${label} `;
    return { ...mention, start, end: start + label.length };
  });
  return postMessage(deps, auth, { roomId, eventId, text: `${text}please`, mentions, mentionSpans });
}

const agentMention = (id: string): Mention => ({ type: "agent", id });
const userMention = (id: string): Mention => ({ type: "user", id });
const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

async function messages(deps: TestDeps, auth: AuthContext, roomId: string) {
  return (await eventsOf(deps, auth, roomId)).flatMap((event) =>
    event.type === "message.posted" ? [{ seq: event.seq, mentions: event.payload.mentions ?? [] }] : [],
  );
}

const marked = async (deps: TestDeps, auth: AuthContext) =>
  (await listRooms(deps, auth)).filter((room) => room.mentioned).map((room) => room.name);

// fails if: the stored message loses a mention, merges two agents into one or changes their order
it("a message mentioning two agents and a person is stored with exactly those ids, in order", async () => {
  const deps = makeTestDeps();
  const { ada, maya, roomId, atlas, nova } = await scenario(deps);

  const result = await post(deps, ada, roomId, [agentMention(nova), agentMention(atlas), userMention(maya.userId)]);

  expect(codeOf(result)).toBe("ok");
  expect(await messages(deps, maya, roomId)).toEqual([
    {
      seq: 5,
      mentions: [
        { type: "agent", id: nova },
        { type: "agent", id: atlas },
        { type: "user", id: maya.userId },
      ],
    },
  ]);
});

// fails if: the backend reads "@Atlas" in the text and turns it into a mention
it("a message with @Atlas in its text and no mentions is stored without mentions", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await scenario(deps);

  await postMessage(deps, ada, { roomId, eventId: nextEventId(), text: "@Atlas sum it up" });

  expect(await messages(deps, ada, roomId)).toEqual([{ seq: 5, mentions: [] }]);
});

// fails if: a mention of a person who is not in the Room is stored
it("a mention of a person who is not in the Room, or of another workspace, is refused", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  await removeRoomMember(deps, ada, { roomId, eventId: nextEventId(), userId: bea.userId });
  const outsider = await personIn(deps, ada.workspaceId, zed, "member");
  const other = await ownerOfNewWorkspace(deps, { ...zed, subject: "google-zed-2", email: "zed2@other.test" }, "Other");

  for (const userId of [bea.userId, outsider.auth.userId, other.auth.userId]) {
    expect(await post(deps, ada, roomId, [userMention(userId)])).toEqual({
      ok: false,
      error: { code: "mention_not_available", mention: { type: "user", id: userId } },
    });
  }
  expect(await messages(deps, ada, roomId)).toEqual([]);
});

// fails if: an archived agent can be mentioned, or a restored one cannot without being added again
it("an agent archived in the catalog cannot be mentioned, and can again once restored", async () => {
  const deps = makeTestDeps();
  const { ada, maya, roomId, atlas } = await scenario(deps);
  await archiveAgent(deps, ada, atlas);

  expect(codeOf(await post(deps, maya, roomId, [agentMention(atlas)]))).toBe("mention_not_available");
  expect(await messages(deps, maya, roomId)).toEqual([]);

  await restoreAgent(deps, ada, atlas, {});
  expect(codeOf(await post(deps, maya, roomId, [agentMention(atlas)]))).toBe("ok");
  expect(await messages(deps, maya, roomId)).toEqual([{ seq: 5, mentions: [{ type: "agent", id: atlas }] }]);
});

// fails if: a message picked the agent before it was removed and is stored mentioning an agent no longer in the Room
it("removing the agent between choosing it and sending refuses the message", async () => {
  const deps = makeTestDeps();
  const { ada, maya, roomId, atlas, nova } = await scenario(deps);
  await removeRoomAgent(deps, ada, { roomId, eventId: nextEventId(), agentId: atlas });

  expect(await post(deps, maya, roomId, [agentMention(nova), agentMention(atlas)])).toEqual({
    ok: false,
    error: { code: "mention_not_available", mention: { type: "agent", id: atlas } },
  });
  expect(await messages(deps, maya, roomId)).toEqual([]);
  expect(deps.logger.lines.filter((line) => line.msg === "room mention refused")).toEqual([
    expect.objectContaining({ reason: "agent_not_available", mention: `agent_${atlas}` }),
  ]);
});

// fails if: a removal and a mention racing for the Room leave a message that mentions an agent already removed
it("a removal and a message mentioning the agent at the same time end refused or valid, never with a mention of an absent agent", async () => {
  const deps = makeTestDeps();
  const { ada, maya, roomId, atlas } = await scenario(deps);

  const [removal, message] = await holdingRoom(roomId, async () => {
    const first = await startAndWait(1, () =>
      removeRoomAgent(deps, ada, { roomId, eventId: nextEventId(), agentId: atlas }),
    );
    const second = await startAndWait(2, () => post(deps, maya, roomId, [agentMention(atlas)]));
    return [first.pending, second.pending] as const;
  });

  expect(codeOf(await removal)).toBe("ok");
  const posted = await message;
  const events = await eventsOf(deps, ada, roomId);
  const removedAt = events.find((event) => event.type === "agent.removed")?.seq ?? 0;
  if (posted.ok) expect(posted.value.event.seq).toBeLessThan(removedAt);
  else expect(posted.error.code).toBe("mention_not_available");
  // Whichever came first, no message after the removal mentions Atlas.
  expect(
    events.filter(
      (event) =>
        event.type === "message.posted" &&
        event.seq > removedAt &&
        (event.payload.mentions ?? []).some((m) => m.id === atlas),
    ),
  ).toEqual([]);
});

// fails if: resending the same event_id writes the message or its mentions a second time
it("resending a message with mentions and the same event_id stores it once", async () => {
  const deps = makeTestDeps();
  const { ada, roomId, atlas } = await scenario(deps);
  const eventId = nextEventId();

  await post(deps, ada, roomId, [agentMention(atlas)], eventId);
  const again = await post(deps, ada, roomId, [agentMention(atlas)], eventId);

  expect(again.ok && again.value.resent).toBe(true);
  expect(await messages(deps, ada, roomId)).toEqual([{ seq: 5, mentions: [{ type: "agent", id: atlas }] }]);
});

// fails if: the mark shows for someone not mentioned, for a self-mention, or stays after the Room was opened
it("a mention marks the Room for the person mentioned only, and opening it clears the mark for good", async () => {
  const deps = makeTestDeps();
  const { ada, maya, bea, roomId } = await scenario(deps);

  const posted = await post(deps, ada, roomId, [userMention(maya.userId), userMention(ada.userId)]);
  if (!posted.ok) throw new Error(posted.error.code);

  expect(await marked(deps, maya)).toEqual(["Launch"]);
  expect(await marked(deps, bea)).toEqual([]);
  expect(await marked(deps, ada)).toEqual([]);

  expect(codeOf(await markRoomRead(deps, maya, { roomId, seq: posted.value.event.seq }))).toBe("ok");
  expect(await marked(deps, maya)).toEqual([]);
  // Read again, as a reload does.
  expect(await marked(deps, maya)).toEqual([]);
});

// fails if: a tab behind moves the last read seq back, and an old mention marks the Room again
it("the last read seq never goes down, even with two tabs reading at different places", async () => {
  const deps = makeTestDeps();
  const { ada, maya, roomId } = await scenario(deps);
  await post(deps, ada, roomId, [userMention(maya.userId)]);
  await post(deps, ada, roomId, [userMention(maya.userId)]);
  await post(deps, ada, roomId, []);

  // seq 5 and 6 mention Maya; 7 does not. One tab is at 7, the other still at 5.
  await Promise.all([markRoomRead(deps, maya, { roomId, seq: 7 }), markRoomRead(deps, maya, { roomId, seq: 5 })]);
  await markRoomRead(deps, maya, { roomId, seq: 5 });
  expect(await marked(deps, maya)).toEqual([]);

  await post(deps, ada, roomId, [userMention(maya.userId)]);
  expect(await marked(deps, maya)).toEqual(["Launch"]);
});

// fails if: a seq past the end of the Room is stored, and hides the mention that comes next
it("a seq past the Room's last one counts only up to it", async () => {
  const deps = makeTestDeps();
  const { ada, maya, roomId } = await scenario(deps);

  await markRoomRead(deps, maya, { roomId, seq: 1_000 });
  await post(deps, ada, roomId, [userMention(maya.userId)]);

  expect(await marked(deps, maya)).toEqual(["Launch"]);
});

// fails if: a person outside the Room, or of another workspace, moves anything or learns the Room exists
it("marking a Room read is refused to who is not in it", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await scenario(deps);
  const outsider = await personIn(deps, ada.workspaceId, zed, "member");
  const other = await ownerOfNewWorkspace(deps, { ...zed, subject: "google-zed-2", email: "zed2@other.test" }, "Other");

  expect(codeOf(await markRoomRead(deps, outsider.auth, { roomId, seq: 1 }))).toBe("room_not_found");
  expect(codeOf(await markRoomRead(deps, other.auth, { roomId, seq: 1 }))).toBe("room_not_found");
});

// fails if: the person mentioned is not told while their list is open, or someone else is told
it("a mention reaches, as it happens, only the person mentioned", async () => {
  const deps = makeTestDeps();
  const { ada, maya, bea, roomId } = await scenario(deps);
  const heard = new Map<string, string[]>([
    ["maya", []],
    ["bea", []],
    ["ada", []],
  ]);
  const stops = await Promise.all(
    (
      [
        ["maya", maya],
        ["bea", bea],
        ["ada", ada],
      ] as const
    ).map(([name, auth]) => followMentions(deps, auth, (mentionedIn) => heard.get(name)?.push(mentionedIn))),
  );

  await post(deps, ada, roomId, [userMention(maya.userId), userMention(ada.userId)]);

  await expect.poll(() => heard.get("maya")).toEqual([roomId]);
  // Maya mentioning herself is heard by no one; Bea mentioning her is. By then the others would have heard the first.
  await post(deps, maya, roomId, [userMention(maya.userId)]);
  await post(deps, bea, roomId, [userMention(maya.userId)]);
  await expect.poll(() => heard.get("maya")).toEqual([roomId, roomId]);
  expect(heard.get("bea")).toEqual([]);
  expect(heard.get("ada")).toEqual([]);
  await Promise.all(stops.map((stop) => stop()));
});

// fails if: an Owner who only reads the Room can be mentioned in it, or gets its "@", before they join it (#21)
it("an Owner who only reads the Room cannot be mentioned in it until they join", async () => {
  const deps = makeTestDeps();
  const { ada, maya, roomId } = await scenario(deps);
  const reader = (await personIn(deps, ada.workspaceId, olga, "owner")).auth;
  const opened = await getRoom(deps, reader, roomId);
  if (!opened.ok) throw new Error(opened.error.code);
  const heard: string[] = [];
  const stop = await followMentions(deps, reader, (mentionedIn) => heard.push(mentionedIn));

  expect(await post(deps, maya, roomId, [userMention(reader.userId)])).toEqual({
    ok: false,
    error: { code: "mention_not_available", mention: { type: "user", id: reader.userId } },
  });
  expect(await messages(deps, ada, roomId)).toEqual([]);
  expect(await marked(deps, reader)).toEqual([]);

  const joined = await joinRoom(deps, reader, { roomId, eventId: nextEventId() }, entryAccess);
  if (!joined.ok) throw new Error(joined.error.code);
  expect(codeOf(await post(deps, maya, roomId, [userMention(reader.userId)]))).toBe("ok");
  await expect.poll(() => heard).toEqual([roomId]);
  expect(await marked(deps, reader)).toEqual(["Launch"]);
  await stop();
});
