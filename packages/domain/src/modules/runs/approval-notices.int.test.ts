import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { askApproval, giveAtlasTools, linearTool, toolServerFor } from "../../testing/tools.ts";
import { createCollection, grantAccess, linkCollection, revokeAccess } from "../library/index.ts";
import { createRoom, followAttention, followMentions, postMessage } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { decideApproval } from "./decide-approval.ts";
import { endStoppedRun } from "./end-stopped-run.ts";
import { expireApproval } from "./expire-approval.ts";
import { listRoomsWithApprovals } from "./list-rooms-with-approvals.ts";
import { queueRuns } from "./queue-runs.ts";
import { resumeAfterDecision } from "./resume-after-decision.ts";
import { stopRun } from "./stop-run.ts";

// #388 (P12, E10 of epic #4): the notices of a pending approval, inside the product: every active member of the Room
// hears, on their own channel, that its pending approvals changed, and reads how many there are in their list of
// Rooms. Never the request itself.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const dan = { subject: "google-dan", email: "dan@acme.test", name: "Dan" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";
const CANARY = "zebra-canary-7731";

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

async function withLinear() {
  linear = await startFakeLinearMcpServer(TOKEN);
  return { deps: makeTestDeps({ toolServer: toolServerFor(linear) }), linear };
}

/** Ada's Room with Atlas given the Linear Tool, Bea an active member of it, and the message a run answers. */
async function scenario(deps: TestDeps, server: FakeLinearMcpServer) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas file the Safari bug");
  const toolId = await linearTool(deps, owner, server, { token: TOKEN });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const ask = () =>
    askApproval(deps, owner, {
      roomId,
      agentId,
      triggerSeq: requestSeq,
      toolId,
      args: { title: `Checkout fails on Safari ${CANARY}`, team: "ENG" },
    });
  return { owner, member, roomId, agentId, ask };
}

/** What each of `people` hears of attention until `stop`. */
async function listen(deps: TestDeps, people: Record<string, AuthContext>) {
  const heard: Record<string, string[]> = {};
  const stops = await Promise.all(
    Object.entries(people).map(([name, auth]) => {
      heard[name] = [];
      return followAttention(deps, auth, (roomId, kind) => {
        if (kind === "approvals") heard[name]?.push(roomId);
      });
    }),
  );
  return { heard, stop: () => Promise.all(stops.map((stop) => stop())) };
}

// fails if: an active member of the Room is not told, as it happens, that an approval is pending there, or that it was
// decided
it("every active member of the Room hears that an approval is pending, and again once it is decided", async () => {
  const { deps, linear } = await withLinear();
  const { owner, member, roomId, ask } = await scenario(deps, linear);
  const { heard, stop } = await listen(deps, { ada: owner, bea: member });
  try {
    const { approvalId } = await ask();
    await expect.poll(() => heard).toEqual({ ada: [roomId], bea: [roomId] });

    const decided = await decideApproval(deps, member, {
      roomId,
      approvalId,
      eventId: randomUUID(),
      decision: "approve",
    });
    expect(decided.ok).toBe(true);
    await expect.poll(() => heard).toEqual({ ada: [roomId, roomId], bea: [roomId, roomId] });
  } finally {
    await stop();
  }
});

// fails if: an approval that nobody decided in its time leaves the Room marked in the members' lists until they read it
// again (P9: the expiry is a decision too)
it("every active member hears that an approval expired", async () => {
  const { deps, linear } = await withLinear();
  const { owner, member, roomId, ask } = await scenario(deps, linear);
  const { approvalId } = await ask();
  const { heard, stop } = await listen(deps, { ada: owner, bea: member });
  try {
    const expired = await expireApproval(deps, owner, { approvalId });
    expect(expired).toMatchObject({ expired: true, noticed: 2 });
    await expect.poll(() => heard).toEqual({ ada: [roomId], bea: [roomId] });
    // Expiring it again changes nothing, and tells no one.
    expect(await expireApproval(deps, owner, { approvalId })).toMatchObject({ expired: false, noticed: 0 });
  } finally {
    await stop();
  }
});

/**
 * The scenario, and: Cal suspended in the Room, as he lost the Collection it requires (#304); Dan of the workspace,
 * an active member of another Room only; Bob, the Owner of another workspace.
 */
async function bystanders(deps: TestDeps, server: FakeLinearMcpServer) {
  const room = await scenario(deps, server);
  const { owner, member, roomId } = room;
  const suspended = await memberOfRoom(deps, owner, roomId, cal);
  const created = await createCollection(deps, owner, { name: "Engineering", items: [] });
  if (!created.ok) throw new Error(created.error.code);
  const collectionId = created.value.id;
  for (const person of [member, suspended]) {
    const granted = await grantAccess(deps, owner, { collectionId, userId: person.userId });
    if (!granted.ok) throw new Error(granted.error.code);
  }
  const linked = await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId });
  if (!linked.ok) throw new Error(linked.error.code);
  const revoked = await revokeAccess(deps, owner, { collectionId, userId: suspended.userId });
  if (!revoked.ok) throw new Error(revoked.error.code);
  const elsewhere = (await personIn(deps, owner.workspaceId, dan, "member")).auth;
  const other = await createRoom(deps, elsewhere, { name: "Hiring" });
  if (!other.ok) throw new Error(other.error.code);
  const outsider = (await ownerOfNewWorkspace(deps, bob, "Globex")).auth;
  return { ...room, suspended, elsewhere, outsider };
}

/** Every message on the person's channel, as it travels. */
async function channelOf(deps: TestDeps, auth: AuthContext) {
  const messages: string[] = [];
  const stop = await deps.redis.subscribe(`person:${auth.userId}`, (message) => messages.push(message));
  return { messages, stop };
}

// fails if: a suspended member, a member of another Room or a person of another workspace hears the notice, or the
// notice carries anything of the request
it("a suspended member, a member of another Room and another workspace hear nothing, and no notice carries the request", async () => {
  const { deps, linear } = await withLinear();
  const { owner, member, roomId, suspended, elsewhere, outsider, ask } = await bystanders(deps, linear);
  const people = { ada: owner, cal: suspended, dan: elsewhere, bob: outsider };
  const { heard, stop } = await listen(deps, people);
  const mentioned: string[] = [];
  const stopMentions = await Promise.all(
    [suspended, elsewhere, outsider].map((auth) => followMentions(deps, auth, (id) => mentioned.push(id))),
  );
  const channels = await Promise.all(Object.values(people).map((auth) => channelOf(deps, auth)));
  try {
    const { approvalId } = await ask();
    const decided = await decideApproval(deps, member, {
      roomId,
      approvalId,
      eventId: randomUUID(),
      decision: "decline",
    });
    expect(decided.ok).toBe(true);
    for (const channel of channels) {
      const auth = Object.values(people)[channels.indexOf(channel)];
      if (auth) await deps.redis.publish(`person:${auth.userId}`, "barrier");
      await expect.poll(() => channel.messages.at(-1)).toBe("barrier");
    }
    // Ada hears both approvals; the start also announces working (#417).
    await expect.poll(() => heard.ada).toEqual([roomId, roomId]);
    expect(heard).toEqual({ ada: [roomId, roomId], cal: [], dan: [], bob: [] });
    expect(mentioned).toEqual([]);
    const travelled = channels.flatMap((channel) => channel.messages).filter((message) => message !== "barrier");
    expect(travelled).toHaveLength(3);
    expect(travelled.filter((message) => message.includes(CANARY))).toEqual([]);
    expect(travelled.map((message) => JSON.parse(message))).toEqual([
      { roomId, attention: "working" },
      { roomId, attention: "approvals" },
      { roomId, attention: "approvals" },
    ]);
  } finally {
    await Promise.all([stop(), ...stopMentions.map((each) => each()), ...channels.map((channel) => channel.stop())]);
  }
});

/** The Rooms of the person's list, by name, with how many approvals each waits for; a suspended one, `suspended`. */
async function pendingIn(deps: TestDeps, auth: AuthContext) {
  const rooms = await listRoomsWithApprovals(deps, auth);
  return Object.fromEntries(rooms.map((room) => [room.name, room.suspended ? "suspended" : room.pendingApprovals]));
}

// fails if: the list of Rooms does not count the approvals pending in each, counts a decided one, shows the count to
// a suspended member, or counts the approvals of another workspace's Room
it("every active member reads one pending approval in the list of Rooms while it waits, and none once decided", async () => {
  const { deps, linear } = await withLinear();
  const { owner, member, roomId, suspended, elsewhere, outsider, ask } = await bystanders(deps, linear);

  const { approvalId } = await ask();

  expect(await pendingIn(deps, owner)).toEqual({ General: 1 });
  expect(await pendingIn(deps, member)).toEqual({ General: 1 });
  expect(await pendingIn(deps, suspended)).toEqual({ General: "suspended" });
  expect(await pendingIn(deps, elsewhere)).toEqual({ Hiring: 0 });
  expect(await pendingIn(deps, outsider)).toEqual({ General: 0 });
  const decided = await decideApproval(deps, member, {
    roomId,
    approvalId,
    eventId: randomUUID(),
    decision: "approve",
  });
  expect(decided.ok).toBe(true);
  expect(await pendingIn(deps, owner)).toEqual({ General: 0 });
  expect(await pendingIn(deps, member)).toEqual({ General: 0 });
});

// fails if: participation is read before suspension but approvals are counted from a later snapshot
it("a suspension between participation and approval reads cannot reveal a later approval", async () => {
  const { deps, linear } = await withLinear();
  const { owner, member, roomId, agentId, ask } = await scenario(deps, linear);
  const created = await createCollection(deps, owner, { name: "Engineering", items: [] });
  if (!created.ok) throw new Error(created.error.code);
  const collectionId = created.value.id;
  const granted = await grantAccess(deps, owner, { collectionId, userId: member.userId });
  if (!granted.ok) throw new Error(granted.error.code);
  const linked = await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId });
  if (!linked.ok) throw new Error(linked.error.code);

  const reader = makeTestDeps();
  const reached = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let paused = false;
  // Intercept only pg's delivery of a real query result, after its snapshot was read. Both pool queries and
  // transaction queries still go to Postgres; writes use a separate pool and can commit while this read waits.
  const barrier = <T extends pg.Pool["query"] | pg.PoolClient["query"]>(query: T): T =>
    new Proxy(query, {
      apply(target, client, args) {
        const result = Reflect.apply(target, client, args);
        const sql = typeof args[0] === "string" ? args[0] : args[0]?.text;
        if (result instanceof Promise && sql?.includes('from "room_member"') && !paused) {
          paused = true;
          return result.then(async (rows) => {
            reached.resolve();
            await resume.promise;
            return rows;
          });
        }
        return result;
      },
    });
  reader.db.$client.query = barrier(reader.db.$client.query);
  reader.db.$client.on("connect", (client) => {
    client.query = barrier(client.query);
  });
  const reading = listRoomsWithApprovals(reader, member);
  try {
    await reached.promise;
    const revoked = await revokeAccess(deps, owner, { collectionId, userId: member.userId });
    if (!revoked.ok) throw new Error(revoked.error.code);
    await ask();
    const trigger = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "Another request" });
    if (!trigger.ok) throw new Error(trigger.error.code);
    const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: trigger.value.event.seq, agentIds: [agentId] });
    if (!queued) throw new Error("Missing run");
    expect(await changeRunState(deps, owner, { runId: queued.runId, status: "working" })).toMatchObject({ ok: true });
    resume.resolve();
    expect((await reading).find((room) => room.id === roomId)).toMatchObject({
      suspended: false,
      pendingApprovals: 0,
      agentWorking: false,
    });
    expect((await listRoomsWithApprovals(deps, member)).find((room) => room.id === roomId)).toMatchObject({
      suspended: true,
      pendingApprovals: 0,
      agentWorking: false,
    });
    expect((await listRoomsWithApprovals(deps, owner)).find((room) => room.id === roomId)).toMatchObject({
      suspended: false,
      pendingApprovals: 1,
      agentWorking: true,
    });
  } finally {
    resume.resolve();
    await reading;
  }
});

// fails if: resending an approval decision publishes a second notice on any active member's channel
it.each(["approve", "decline"] as const)("resending an %s decision tells no member again", async (decision) => {
  const { deps, linear } = await withLinear();
  const { owner, member, roomId, ask } = await scenario(deps, linear);
  const { approvalId } = await ask();
  const channels = await Promise.all([owner, member].map((auth) => channelOf(deps, auth)));
  const input = { roomId, approvalId, eventId: randomUUID(), decision };
  try {
    expect(await decideApproval(deps, member, input)).toMatchObject({ ok: true, value: { decided: true } });
    expect(await decideApproval(deps, member, input)).toMatchObject({ ok: true, value: { decided: false } });
    // The sentinel follows every notice on the same subscription; observing it proves earlier delivery completed.
    for (const auth of [owner, member]) await deps.redis.publish(`person:${auth.userId}`, "barrier");
    for (const channel of channels) {
      await expect.poll(() => channel.messages.at(-1)).toBe("barrier");
      expect(channel.messages).toEqual([JSON.stringify({ roomId, attention: "approvals" }), "barrier"]);
    }
  } finally {
    await Promise.all(channels.map((channel) => channel.stop()));
  }
});

// fails if: cancelling a pending approval by stopping its run leaves active members' Room lists stale
it("stopping a run tells active members once that its pending approval was cancelled", async () => {
  const { deps, linear } = await withLinear();
  const { owner, member, roomId, suspended, elsewhere, outsider, ask } = await bystanders(deps, linear);
  const { runId } = await ask();
  expect(await pendingIn(deps, member)).toEqual({ General: 1 });
  const { heard, stop } = await listen(deps, {
    ada: owner,
    bea: member,
    cal: suspended,
    dan: elsewhere,
    bob: outsider,
  });
  const channel = await channelOf(deps, owner);
  try {
    expect(await stopRun(deps, member, { roomId, runId, eventId: randomUUID() })).toMatchObject({ ok: true });
    expect(await endStoppedRun(deps, owner, { runId })).toMatchObject({ ok: true, value: { outcome: "stopped" } });
    expect(await pendingIn(deps, member)).toEqual({ General: 0 });
    await expect.poll(() => heard).toEqual({ ada: [roomId], bea: [roomId], cal: [], dan: [], bob: [] });
    expect(await endStoppedRun(deps, owner, { runId })).toMatchObject({ ok: true, value: { resent: true } });
    await deps.redis.publish(`person:${owner.userId}`, "barrier");
    await expect.poll(() => channel.messages.at(-1)).toBe("barrier");
    expect(channel.messages).toEqual([
      JSON.stringify({ roomId, attention: "approvals" }),
      JSON.stringify({ roomId, attention: "working" }),
      "barrier",
    ]);
  } finally {
    await Promise.all([stop(), channel.stop()]);
  }
});

// fails if: a resumed run remains unmarked after the approval notice has already refreshed the list.
it("resuming after a decision announces working again and restores the Room mark", async () => {
  const { deps, linear } = await withLinear();
  const { owner, member, roomId, ask } = await scenario(deps, linear);
  const { approvalId, runId } = await ask();
  expect((await listRoomsWithApprovals(deps, member)).find((room) => room.id === roomId)).toMatchObject({
    agentWorking: false,
  });
  expect(
    await decideApproval(deps, member, { roomId, approvalId, eventId: randomUUID(), decision: "approve" }),
  ).toMatchObject({ ok: true });
  const channel = await channelOf(deps, member);
  try {
    expect(await resumeAfterDecision(deps, owner, { runId, approvalId })).toMatchObject({ ok: true });
    expect(await resumeAfterDecision(deps, owner, { runId, approvalId })).toMatchObject({ ok: true });
    expect((await listRoomsWithApprovals(deps, member)).find((room) => room.id === roomId)).toMatchObject({
      agentWorking: true,
    });
    await deps.redis.publish(`person:${member.userId}`, "barrier");
    await expect.poll(() => channel.messages.at(-1)).toBe("barrier");
    expect(channel.messages).toEqual([JSON.stringify({ roomId, attention: "working" }), "barrier"]);
  } finally {
    await channel.stop();
  }
});
