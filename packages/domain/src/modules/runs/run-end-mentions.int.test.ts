import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { memberOfRoom, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { createCollection, grantAccess, linkCollection, revokeAccess } from "../library/index.ts";
import { followMentions, listRooms, markRoomRead, postMessage } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

// #388 (P12, E10 of epic #4): the reply of a run, or the line of its failure, counts as a mention of who asked for it:
// the "@" beside the Room in their list, and `room.mentioned` on their channel, as a person's mention does (#17).

type TestDeps = ReturnType<typeof makeTestDeps>;

const adaAccount = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const beaAccount = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const danAccount = { subject: "google-dan", email: "dan@acme.test", name: "Dan" };
const bobAccount = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

/** Ada's Room with Atlas, Bea an active member of it, and Ada's message to Atlas, read by both. */
async function scenario(deps: TestDeps) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, adaAccount, "@Atlas sum it up");
  const member = await memberOfRoom(deps, owner, roomId, beaAccount);
  for (const auth of [owner, member]) await read(deps, auth, roomId);
  return { owner, member, roomId, agentId, requestSeq };
}

/** `auth` read the Room up to its last event: nothing in it is new to them. */
async function read(deps: TestDeps, auth: AuthContext, roomId: string) {
  const read = await markRoomRead(deps, auth, { roomId, seq: 1_000 });
  if (!read.ok) throw new Error(read.error.code);
}

/** The run of Atlas for the message at `triggerSeq`, asked by `auth`, working. */
async function workingRun(deps: TestDeps, auth: AuthContext, input: { roomId: string; agentId: string; seq: number }) {
  const [run] = await queueRuns(deps, auth, { roomId: input.roomId, triggerSeq: input.seq, agentIds: [input.agentId] });
  if (!run) throw new Error("no run was queued");
  const working = await changeRunState(deps, auth, { runId: run.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  return run.runId;
}

/** The names of the Rooms the person's list marks with "@". */
async function marked(deps: TestDeps, auth: AuthContext) {
  return (await listRooms(deps, auth)).filter((room) => room.mentioned).map((room) => room.name);
}

async function hearing(deps: TestDeps, auth: AuthContext) {
  const heard: string[] = [];
  const stop = await followMentions(deps, auth, (roomId) => heard.push(roomId));
  return { heard, stop };
}

// fails if: who asked for a run is not told, as it happens and in their list, that its reply is in the Room, or
// someone else is
it("who asked hears room.mentioned and has the @ once the run's reply is posted, and no one else", async () => {
  const deps = makeTestDeps();
  const { owner, member, roomId, agentId, requestSeq } = await scenario(deps);
  const runId = await workingRun(deps, owner, { roomId, agentId, seq: requestSeq });
  const ada = await hearing(deps, owner);
  const bea = await hearing(deps, member);
  try {
    const posted = await postRunReply(deps, owner, { runId, text: "Here is the summary." });
    expect(posted).toMatchObject({ ok: true, value: { outcome: "posted", resent: false } });

    await expect.poll(() => ada.heard).toEqual([roomId]);
    expect(await marked(deps, owner)).toEqual(["General"]);
    expect(bea.heard).toEqual([]);
    expect(await marked(deps, member)).toEqual([]);
  } finally {
    await Promise.all([ada.stop(), bea.stop()]);
  }
});

// fails if: who asked for a run is not told that it failed or stopped at a limit, or is told again on a resend
it.each([
  ["failed", "model_unavailable"],
  ["stopped at a limit", "step_limit"],
] as const)("who asked hears room.mentioned and has the @ when their run %s", async (_, outcome) => {
  const deps = makeTestDeps();
  const { owner, member, roomId, agentId } = await scenario(deps);
  // Bea asks this time: the line names her, and Ada, who wrote the Room's first message, is not told.
  const text = "@Atlas check the numbers";
  const asked = await postMessage(deps, member, { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) });
  if (!asked.ok) throw new Error(asked.error.code);
  for (const auth of [owner, member]) await read(deps, auth, roomId);
  const runId = await workingRun(deps, member, { roomId, agentId, seq: asked.value.event.seq });
  const ada = await hearing(deps, owner);
  const bea = await hearing(deps, member);
  const messages: string[] = [];
  const stopChannel = await deps.redis.subscribe(`person:${member.userId}`, (message) => messages.push(message));
  try {
    const ended = await endRunWithoutReply(deps, member, { runId, outcome });
    expect(ended).toMatchObject({ ok: true, value: { outcome, resent: false } });

    await expect.poll(() => bea.heard).toEqual([roomId]);
    expect(await marked(deps, member)).toEqual(["General"]);
    expect(ada.heard).toEqual([]);
    expect(await marked(deps, owner)).toEqual([]);
    // Ending it again tells no one again.
    expect(await endRunWithoutReply(deps, member, { runId, outcome })).toMatchObject({
      ok: true,
      value: { resent: true },
    });
    // The sentinel follows every notice on the same subscription, so absence is checked after delivery completed.
    await deps.redis.publish(`person:${member.userId}`, "barrier");
    await expect.poll(() => messages.at(-1)).toBe("barrier");
    expect(messages.filter((message) => message !== "barrier")).toHaveLength(2);
    expect(messages[0]).toBe(JSON.stringify({ roomId, attention: "working" }));
    expect(bea.heard).toEqual([roomId]);
  } finally {
    await Promise.all([ada.stop(), bea.stop(), stopChannel()]);
  }
});

// fails if: a run's end reaches who asked for it once they are suspended in the Room (#304), or reaches another
// workspace
it("who asked and was suspended since, and another workspace, hear nothing of the run's end", async () => {
  const deps = makeTestDeps();
  const { owner, member, roomId, agentId } = await scenario(deps);
  const third = await memberOfRoom(deps, owner, roomId, danAccount);
  const created = await createCollection(deps, owner, { name: "Engineering", items: [] });
  if (!created.ok) throw new Error(created.error.code);
  const collectionId = created.value.id;
  for (const person of [member, third]) {
    const granted = await grantAccess(deps, owner, { collectionId, userId: person.userId });
    if (!granted.ok) throw new Error(granted.error.code);
  }
  const linked = await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId });
  if (!linked.ok) throw new Error(linked.error.code);
  const text = "@Atlas check the numbers";
  const asked = await postMessage(deps, member, { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) });
  if (!asked.ok) throw new Error(asked.error.code);
  const runId = await workingRun(deps, member, { roomId, agentId, seq: asked.value.event.seq });
  const revoked = await revokeAccess(deps, owner, { collectionId, userId: member.userId });
  if (!revoked.ok) throw new Error(revoked.error.code);
  const outsider = (await ownerOfNewWorkspace(deps, bobAccount, "Globex")).auth;
  const ada = await hearing(deps, owner);
  const bea = await hearing(deps, member);
  const bob = await hearing(deps, outsider);
  try {
    const ended = await endRunWithoutReply(deps, member, { runId, outcome: "model_unavailable" });
    expect(ended).toMatchObject({ ok: true, value: { outcome: "model_unavailable", resent: false } });
    // Dan's mention of Ada, posted after the end, is heard by her: had Bea or Bob been told, they would have by now.
    const mention = { type: "user" as const, id: owner.userId };
    const after = await postMessage(deps, third, {
      roomId,
      eventId: randomUUID(),
      text: "@Ada look",
      mentions: [mention],
      mentionSpans: [{ ...mention, start: 0, end: 4 }],
    });
    expect(after.ok).toBe(true);
    await expect.poll(() => ada.heard).toEqual([roomId]);
    expect(bea.heard).toEqual([]);
    expect(bob.heard).toEqual([]);
    expect(await marked(deps, outsider)).toEqual([]);
  } finally {
    await Promise.all([ada.stop(), bea.stop(), bob.stop()]);
  }
});
