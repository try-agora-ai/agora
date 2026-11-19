import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { joinRoom } from "../../testing/join-room.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgent, roomWithAgents } from "../../testing/runs.ts";
import { askApproval, giveAtlasTools, linearTool, toolServerFor } from "../../testing/tools.ts";
import { markActiveInApp, subscribeToPush } from "../notifications/index.ts";
import { createRoom, listRoomEvents, listRooms, markRoomRead, postMessage, removeRoomMember } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { decideApproval } from "./decide-approval.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { retryRun } from "./retry-run.ts";
import { listWaitingOnYou } from "./waiting-on-you.ts";

// ADR-0126: "Waiting on you" lists what needs the person, from what the product keeps; ADR-0124: browser
// notifications of it, generic, to whoever does not have the app open.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const dan = { subject: "google-dan", email: "dan@acme.test", name: "Dan" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";
const CANARY = "zebra-canary-7731";

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

/**
 * Ada's Room with Atlas given the Linear Tool and a run of hers that asks for an approval; Bea an active member of
 * it; Dan of the workspace in another Room only; Bob the Owner of another workspace.
 */
async function scenario() {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas file the Safari bug");
  const toolId = await linearTool(deps, owner, linear, { token: TOKEN });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const elsewhere = (await personIn(deps, owner.workspaceId, dan, "member")).auth;
  const other = await createRoom(deps, elsewhere, { name: "Hiring" });
  if (!other.ok) throw new Error(other.error.code);
  const outsider = (await ownerOfNewWorkspace(deps, bob, "Globex")).auth;
  const [room] = await listRooms(deps, owner);
  const ask = () =>
    askApproval(deps, owner, {
      roomId,
      agentId,
      triggerSeq: requestSeq,
      toolId,
      args: { title: `Checkout fails on Safari ${CANARY}`, team: "ENG" },
    });
  return { deps, owner, member, elsewhere, outsider, roomId, roomName: room?.name ?? "", agentId, requestSeq, ask };
}

/** A clock one second further at each reading: the events of a test then have an order of their own. */
function tickingClock() {
  let at = Date.parse("2026-01-01T00:00:00.000Z");
  return {
    now: () => {
      at += 1000;
      return new Date(at);
    },
  };
}

/** A run of `agentId` that `requester` asked for with the message at `seq`, moved to working. */
async function workingRun(deps: TestDeps, requester: AuthContext, roomId: string, agentId: string, seq: number) {
  const [queued] = await queueRuns(deps, requester, { roomId, triggerSeq: seq, agentIds: [agentId] });
  if (!queued) throw new Error("no run was queued");
  const working = await changeRunState(deps, requester, { runId: queued.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  return queued.runId;
}

async function reply(
  deps: TestDeps,
  requester: AuthContext,
  run: { roomId: string; agentId: string; seq: number },
  text: string,
) {
  const runId = await workingRun(deps, requester, run.roomId, run.agentId, run.seq);
  const posted = await postRunReply(deps, requester, { runId, text });
  if (!posted.ok) throw new Error(posted.error.code);
}

/** A new message of `requester` asking `agentId`, whose run fails. */
async function fail(deps: TestDeps, requester: AuthContext, run: { roomId: string; agentId: string }) {
  const asked = await postMessage(deps, requester, { roomId: run.roomId, eventId: randomUUID(), text: "@Atlas again" });
  if (!asked.ok) throw new Error(asked.error.code);
  const runId = await workingRun(deps, requester, run.roomId, run.agentId, asked.value.event.seq);
  const ended = await endRunWithoutReply(deps, requester, { runId, outcome: "model_unavailable" });
  if (!ended.ok) throw new Error(ended.error.code);
  return runId;
}

const summary = async (deps: TestDeps, auth: AuthContext) => {
  const waiting = await listWaitingOnYou(deps, auth);
  return {
    approvals: waiting.approvals.map((each) => `${each.agent.name} for ${each.requestedBy.name}: ${each.operation}`),
    agentsWaiting: waiting.agentsWaiting.map((each) => `${each.agent.name}: ${each.kind}`),
    failures: waiting.failures.map((each) => `${each.agent.name} ${each.status} ×${each.count}`),
    mentions: waiting.mentions.map(
      (each) =>
        `${each.mentionedBy.map((who) => who.name).join(", ")}${each.count > 1 ? ` ×${each.count}` : ""} in ${
          each.roomName ?? "your conversation"
        }`,
    ),
    updates: waiting.updates.map(
      (each) =>
        `${each.roomName ?? "your conversation"} · ${each.people.join(", ")} · ${each.unread} new of ${each.count}: ${each.story
          .map((step) => `${step.name}: ${step.text}`)
          .join(" → ")}`,
    ),
    needsYou: waiting.needsYou,
    updatesSinceYouLeft: waiting.updatesSinceYouLeft,
  };
};

const NOTHING = {
  approvals: [],
  agentsWaiting: [],
  failures: [],
  mentions: [],
  updates: [],
  needsYou: 0,
  updatesSinceYouLeft: 0,
};

// fails if: an approval is listed to who cannot decide it, to another Room's member or another workspace, or stays
// listed after it was decided
it("lists the approval to who may decide it and the waiting agent to who asked, until it is decided", async () => {
  const { deps, owner, member, elsewhere, outsider, roomId, ask } = await scenario();
  const { approvalId } = await ask();

  expect(await summary(deps, member)).toEqual({ ...NOTHING, approvals: ["Atlas for Ada: create_issue"], needsYou: 1 });
  expect((await summary(deps, owner)).agentsWaiting).toEqual(["Atlas: write"]);
  expect((await summary(deps, owner)).approvals).toEqual([]);
  expect((await summary(deps, owner)).needsYou).toBe(1);
  expect(await summary(deps, elsewhere)).toEqual(NOTHING);
  expect(await summary(deps, outsider)).toEqual(NOTHING);

  const decided = await decideApproval(deps, member, {
    roomId,
    approvalId,
    eventId: randomUUID(),
    decision: "approve",
  });
  expect(decided.ok).toBe(true);
  expect((await summary(deps, member)).approvals).toEqual([]);
  expect((await summary(deps, owner)).agentsWaiting).toEqual([]);
});

// fails if: replies are listed one per message instead of one per Room, the story is not in the order things happened,
// the badge counts them, an unread mention is told there too (#1156: it needs the person), someone else sees them, or
// reading the Room does not move them, the mention with them, to Earlier
it("groups replies per Room with a one-line story, until the person reads the Room", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds, requestSeq } = await roomWithAgents(deps, ada, ["Dara", "Ceci"]);
  const [dara = "", ceci = ""] = agentIds;
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const outsider = (await ownerOfNewWorkspace(deps, bob, "Globex")).auth;
  await reply(deps, owner, { roomId, agentId: dara, seq: requestSeq }, "Checked the CSV: **three** rows are missing");
  await reply(deps, owner, { roomId, agentId: ceci, seq: requestSeq }, "Flagged two risks in the forecast");
  const text = "@Ada can you check the numbers?";
  const posted = await postMessage(deps, member, {
    roomId,
    eventId: randomUUID(),
    text,
    mentions: [{ type: "user", id: owner.userId }],
    mentionSpans: [{ type: "user", id: owner.userId, start: 0, end: 4 }],
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const [room] = await listRooms(deps, owner);

  const before = await listWaitingOnYou(deps, owner);
  expect(await summary(deps, owner)).toEqual({
    ...NOTHING,
    mentions: [`Bea in ${room?.name}`],
    updates: [
      `${room?.name} · Dara, Ceci · 2 new of 2: Dara: Checked the CSV: **three** rows are missing → Ceci: Flagged two risks in the forecast`,
    ],
    needsYou: 1,
    updatesSinceYouLeft: 2,
  });
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  const daraReply = log.value.events.find((event) => event.type === "message.posted" && event.author.type === "agent");
  expect(before.updates[0]?.firstUnreadSeq).toBe(daraReply?.seq);
  expect(before.updates[0]?.lastSeq).toBe(posted.value.event.seq);
  expect(await summary(deps, member)).toEqual(NOTHING);
  expect(await summary(deps, outsider)).toEqual(NOTHING);

  await markRoomRead(deps, owner, { roomId, seq: before.updates[0]?.lastSeq ?? 0 });
  const after = await listWaitingOnYou(deps, owner);
  expect(after.updates.map((each) => [each.unread, each.count, each.firstUnreadSeq])).toEqual([[0, 3, null]]);
  expect(after.updates[0]?.people).toEqual(["Dara", "Ceci", "Bea"]);
  expect(after.mentions).toEqual([]);
  expect(after.updatesSinceYouLeft).toBe(0);
});

// fails if: failures are listed one by one, a failure retried or followed by a reply of the agent stays, the badge
// does not count them, or someone else sees them
it("collapses the person's failed runs per Room and agent, until retried or answered", async () => {
  const { deps, owner, member, outsider, roomId, agentId, requestSeq } = await scenario();
  const asked = { roomId, agentId, seq: requestSeq };
  await fail(deps, owner, asked);
  await fail(deps, owner, asked);
  const last = await fail(deps, owner, asked);

  const waiting = await listWaitingOnYou(deps, owner);
  expect(await summary(deps, owner)).toEqual({ ...NOTHING, failures: ["Atlas failed ×3"], needsYou: 1 });
  expect(waiting.failures[0]?.runId).toBe(last);
  expect(await summary(deps, member)).toEqual(NOTHING);
  expect(await summary(deps, outsider)).toEqual(NOTHING);

  const retried = await retryRun(deps, owner, { roomId, runId: last });
  if (!retried.ok) throw new Error(retried.error.code);
  expect((await summary(deps, owner)).failures).toEqual([]);

  // The retried run failed too: that one is new.
  await changeRunState(deps, owner, { runId: retried.value.runId, status: "working" });
  await endRunWithoutReply(deps, owner, { runId: retried.value.runId, outcome: "model_unavailable" });
  expect((await summary(deps, owner)).failures).toEqual(["Atlas failed ×1"]);

  await reply(deps, owner, asked, "Done.");
  expect(await summary(deps, owner)).toMatchObject({ failures: [], needsYou: 0 });
});

// fails if: a push carries the request, goes to someone with the app open, to who cannot decide, or to another workspace
it("pushes a generic notice to who it waits on and is away, never the request", async () => {
  const { deps, owner, member, elsewhere, outsider, roomName, ask } = await scenario();
  for (const [auth, endpoint] of [
    [owner, "https://push.test/ada"],
    [member, "https://push.test/bea"],
    [elsewhere, "https://push.test/dan"],
    [outsider, "https://push.test/bob"],
  ] as const) {
    const subscribed = await subscribeToPush(deps, auth, { endpoint, p256dh: "key", auth: "secret" });
    expect(subscribed.ok).toBe(true);
  }

  await ask();
  expect(deps.webPush.sent.map((each) => [each.endpoint, each.message.body]).sort()).toEqual([
    ["https://push.test/ada", `Atlas is waiting on you in #${roomName}`],
    ["https://push.test/bea", `Atlas needs your approval in #${roomName}`],
  ]);
  expect(JSON.stringify(deps.webPush.sent)).not.toContain(CANARY);
});

// fails if: a mention's push carries the message, a subscription the push service dropped is kept, or a person with
// the app open is pushed
it("pushes who mentioned and where, and forgets a subscription the service dropped", async () => {
  const { deps, owner, member, roomId, roomName } = await scenario();
  await subscribeToPush(deps, owner, { endpoint: "https://push.test/ada", p256dh: "key", auth: "secret" });
  await subscribeToPush(deps, owner, { endpoint: "https://push.test/ada-old", p256dh: "key", auth: "secret" });
  deps.webPush.forget("https://push.test/ada-old");
  const mention = async (text: string) => {
    const posted = await postMessage(deps, member, {
      roomId,
      eventId: randomUUID(),
      text,
      mentions: [{ type: "user", id: owner.userId }],
      mentionSpans: [{ type: "user", id: owner.userId, start: 0, end: 4 }],
    });
    if (!posted.ok) throw new Error(posted.error.code);
  };

  await mention(`@Ada ${CANARY}`);
  expect(deps.webPush.sent).toEqual([
    {
      endpoint: "https://push.test/ada",
      message: {
        title: "Agora",
        body: `Bea mentioned you in #${roomName}`,
        url: expect.stringMatching(/^\/rooms\/room_/),
        tag: expect.stringMatching(/^mention:room_/),
      },
    },
  ]);
  deps.webPush.sent.length = 0;
  await mention("@Ada again");
  // The dropped subscription was forgotten: only one browser is tried.
  expect(deps.webPush.sent.map((each) => each.endpoint)).toEqual(["https://push.test/ada"]);

  // With the app open, Ada is told in it, not by her browser.
  deps.webPush.sent.length = 0;
  await markActiveInApp(deps, owner);
  await mention("@Ada once more");
  expect(deps.webPush.sent).toEqual([]);
});

// fails if: a direct mention stays out of "Needs you", reaches someone it does not name, a person outside the Room or
// another workspace, is counted twice in Updates, or stays after the person read the Room past it or replied in it
it("lists a direct mention in Needs you of whom it names, until they read past it or reply", async () => {
  const deps = makeTestDeps();
  const { owner, roomId } = await roomWithAgents(deps, ada, ["Dara"]);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const elsewhere = (await personIn(deps, owner.workspaceId, dan, "member")).auth;
  const outsider = (await ownerOfNewWorkspace(deps, bob, "Globex")).auth;
  const [room] = await listRooms(deps, owner);
  const say = async (author: AuthContext, text: string, mentioned?: AuthContext) => {
    const posted = await postMessage(deps, author, {
      roomId,
      eventId: randomUUID(),
      text,
      ...(mentioned
        ? {
            mentions: [{ type: "user" as const, id: mentioned.userId }],
            mentionSpans: [{ type: "user" as const, id: mentioned.userId, start: 0, end: 4 }],
          }
        : {}),
    });
    if (!posted.ok) throw new Error(posted.error.code);
    return posted.value.event.seq;
  };

  const seq = await say(member, `@Ada ${CANARY}`, owner);
  expect(await summary(deps, owner)).toEqual({ ...NOTHING, mentions: [`Bea in ${room?.name}`], needsYou: 1 });
  const [item] = (await listWaitingOnYou(deps, owner)).mentions;
  expect(item).toMatchObject({
    roomId,
    firstSeq: seq,
    count: 1,
    mentionedBy: [{ type: "user", id: member.userId, name: "Bea" }],
  });
  expect(JSON.stringify(item)).not.toContain(CANARY);
  expect(await summary(deps, member)).toEqual(NOTHING);
  expect(await summary(deps, elsewhere)).toEqual(NOTHING);
  expect(await summary(deps, outsider)).toEqual(NOTHING);

  await markRoomRead(deps, owner, { roomId, seq });
  expect(await summary(deps, owner)).toMatchObject({ mentions: [], needsYou: 0 });

  await say(member, "@Ada and this one?", owner);
  expect((await summary(deps, owner)).mentions).toEqual([`Bea in ${room?.name}`]);
  await say(owner, "On it.");
  expect(await summary(deps, owner)).toMatchObject({ mentions: [], needsYou: 0 });

  // The person named, read in another workspace, and once out of the Room, gets nothing.
  await say(owner, `@Bea ${CANARY}`, member);
  expect((await summary(deps, member)).mentions).toEqual([`Ada in ${room?.name}`]);
  expect(await summary(deps, { ...member, workspaceId: outsider.workspaceId })).toEqual(NOTHING);
  const removed = await removeRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: member.userId });
  if (!removed.ok) throw new Error(removed.error.code);
  expect(await summary(deps, member)).toEqual(NOTHING);
});

// fails if: newer mentions of another Room, read or answered already, push a pending mention out of "Needs you" past
// the reading's limit, or the pending mentions of a Room are not one item with their count
it("keeps a pending mention however many newer things there are in other Rooms", async () => {
  // A clock that moves: with the fixed one every mention has the same time, and which Room is "most recent" falls to
  // the tie-break on the Room id, random within the same millisecond (#1177).
  const deps = makeTestDeps({ clock: tickingClock() });
  const { owner, roomId } = await roomWithAgents(deps, ada, ["Dara"]);
  const second = await createRoom(deps, owner, { name: "Hiring" });
  if (!second.ok) throw new Error(second.error.code);
  const busy = second.value.id;
  const person = await personIn(deps, owner.workspaceId, bea, "member");
  await joinRoom(deps, person.headers, roomId);
  await joinRoom(deps, person.headers, busy);
  const member = person.auth;
  const mention = async (where: string) => {
    const posted = await postMessage(deps, member, {
      roomId: where,
      eventId: randomUUID(),
      text: "@Ada look",
      mentions: [{ type: "user", id: owner.userId }],
      mentionSpans: [{ type: "user", id: owner.userId, start: 0, end: 4 }],
    });
    if (!posted.ok) throw new Error(posted.error.code);
    return posted.value.event.seq;
  };

  await mention(roomId);
  let last = 0;
  for (let each = 0; each < 6; each += 1) last = await mention(busy);
  await markRoomRead(deps, owner, { roomId: busy, seq: last });

  const waiting = await listWaitingOnYou(deps, owner, { eventLimit: 2 });
  expect(waiting.mentions.map((each) => [each.roomId, each.count])).toEqual([[roomId, 1]]);
  expect(waiting.needsYou).toBe(1);

  // Answered in the busy Room without reading it: those leave, and do not take the room of the one still pending.
  for (let each = 0; each < 3; each += 1) await mention(busy);
  const answered = await postMessage(deps, owner, { roomId: busy, eventId: randomUUID(), text: "Seen." });
  if (!answered.ok) throw new Error(answered.error.code);
  const after = await listWaitingOnYou(deps, owner, { eventLimit: 2 });
  expect(after.mentions.map((each) => [each.roomId, each.count])).toEqual([[roomId, 1]]);
  expect(after.needsYou).toBe(1);

  // Many pending in one Room: one item for that Room, with how many, and every Room with one is listed.
  for (let each = 0; each < 3; each += 1) await mention(busy);
  const many = await listWaitingOnYou(deps, owner, { eventLimit: 2 });
  expect(many.mentions.map((each) => [each.roomId, each.count])).toEqual([
    [busy, 3],
    [roomId, 1],
  ]);
  expect(many.needsYou).toBe(2);
});
