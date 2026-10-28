import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgents } from "../../testing/runs.ts";
import { createCollection, grantAccess, linkCollection, revokeAccess } from "../library/index.ts";
import { followAttention } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { listRoomsWithApprovals } from "./list-rooms-with-approvals.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

// fails if: queued runs light the mark, or the first finished run clears it while another is still working.
it("a Room stays marked until its last working run finishes", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds, requestSeq } = await roomWithAgents(deps, ada, ["Atlas", "Clio"]);
  const runs = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds });
  const first = runs[0]?.runId ?? "missing";
  const last = runs[1]?.runId ?? "missing";
  const listed = async () => (await listRoomsWithApprovals(deps, owner)).find((room) => room.id === roomId);
  expect(await listed()).toMatchObject({ agentWorking: false });
  for (const runId of [first, last]) {
    expect(await changeRunState(deps, owner, { runId, status: "working" })).toMatchObject({ ok: true });
  }
  expect(await listed()).toMatchObject({ agentWorking: true });
  expect(await postRunReply(deps, owner, { runId: first, text: "First response" })).toMatchObject({ ok: true });
  expect(await listed()).toMatchObject({ agentWorking: true });
  expect(await postRunReply(deps, owner, { runId: last, text: "Last response" })).toMatchObject({ ok: true });
  expect(await listed()).toMatchObject({ agentWorking: false });
});

// fails if: working changes are not announced to active members, or leak to suspended people, nonmembers or another workspace.
it("working changes reach only active Room members with no message content", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds, requestSeq } = await roomWithAgents(deps, ada, ["Atlas"]);
  const member = await memberOfRoom(deps, owner, roomId, { subject: "bea", email: "bea@acme.test", name: "Bea" });
  const suspended = await memberOfRoom(deps, owner, roomId, { subject: "cal", email: "cal@acme.test", name: "Cal" });
  const elsewhere = (
    await personIn(deps, owner.workspaceId, { subject: "dan", email: "dan@acme.test", name: "Dan" }, "member")
  ).auth;
  const outsider = (
    await ownerOfNewWorkspace(deps, { subject: "bob", email: "bob@globex.test", name: "Bob" }, "Globex")
  ).auth;
  const created = await createCollection(deps, owner, { name: "Engineering", items: [] });
  if (!created.ok) throw new Error(created.error.code);
  const collectionId = created.value.id;
  for (const auth of [member, suspended]) {
    expect(await grantAccess(deps, owner, { collectionId, userId: auth.userId })).toMatchObject({ ok: true });
  }
  expect(await linkCollection(deps, owner, { roomId, collectionId, eventId: randomUUID() })).toMatchObject({
    ok: true,
  });
  expect(await revokeAccess(deps, owner, { collectionId, userId: suspended.userId })).toMatchObject({ ok: true });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds });
  if (!run) throw new Error("Missing run");
  const otherTab = { ...owner, workspaceId: outsider.workspaceId };
  const people = [owner, member, suspended, elsewhere, outsider, otherTab];
  const channels = await Promise.all(
    people.map(async (auth) => {
      const messages: string[] = [];
      const heard: string[] = [];
      const stop = await deps.redis.subscribe(`person:${auth.userId}`, (raw) => messages.push(raw));
      const unfollow = await followAttention(deps, auth, (id) => heard.push(id));
      return { auth, messages, heard, stop, unfollow };
    }),
  );
  try {
    expect(await changeRunState(deps, owner, { runId: run.runId, status: "working" })).toMatchObject({ ok: true });
    expect((await listRoomsWithApprovals(deps, suspended)).find((room) => room.id === roomId)).toMatchObject({
      suspended: true,
      agentWorking: false,
    });
    expect(await postRunReply(deps, owner, { runId: run.runId, text: "secret-canary" })).toMatchObject({ ok: true });
    for (const channel of channels) {
      await deps.redis.publish(`person:${channel.auth.userId}`, "barrier");
      await expect.poll(() => channel.messages.at(-1)).toBe("barrier");
    }
    await expect
      .poll(() => channels.map((channel) => channel.heard))
      .toEqual([[roomId, roomId], [roomId, roomId], [], [], [], []]);
    expect(channels[1]?.messages).toEqual([
      JSON.stringify({ roomId, attention: "working" }),
      JSON.stringify({ roomId, attention: "working" }),
      "barrier",
    ]);
    expect((await listRoomsWithApprovals(deps, suspended)).find((room) => room.id === roomId)).toMatchObject({
      suspended: true,
      agentWorking: false,
    });
    for (const auth of [elsewhere, outsider])
      expect((await listRoomsWithApprovals(deps, auth)).map((room) => room.id)).not.toContain(roomId);
  } finally {
    await Promise.all(channels.flatMap((channel) => [channel.stop(), channel.unfollow()]));
  }
});

// fails if: a terminal transition leaves the mark or sends its working notice more than once on retry.
it.each([
  { status: "failed", outcome: "model_unavailable" },
  { status: "limit_reached", outcome: "step_limit" },
  { status: "cancelled", outcome: "nothing_posted" },
  { status: "done", outcome: "held" },
] as const)("a run ending $status clears its mark and announces once", async (ending) => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds, requestSeq } = await roomWithAgents(deps, ada, ["Atlas"]);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds });
  if (!run) throw new Error("Missing run");
  expect(await changeRunState(deps, owner, { runId: run.runId, status: "working" })).toMatchObject({ ok: true });
  const heard: string[] = [];
  const stop = await followAttention(deps, owner, (id) => heard.push(id));
  const raw: string[] = [];
  const stopChannel = await deps.redis.subscribe(`person:${owner.userId}`, (message) => raw.push(message));
  try {
    const input = { runId: run.runId, ...ending };
    expect(await changeRunState(deps, owner, input)).toMatchObject({ ok: true, value: { resent: false } });
    expect(await changeRunState(deps, owner, input)).toMatchObject({ ok: true, value: { resent: true } });
    await deps.redis.publish(`person:${owner.userId}`, "barrier");
    await expect.poll(() => raw.at(-1)).toBe("barrier");
    expect(
      raw
        .filter((message) => message !== "barrier")
        .map((message) => JSON.parse(message))
        .filter((notice) => "attention" in notice),
    ).toEqual([{ roomId, attention: "working" }]);
    await expect.poll(() => heard).toEqual([roomId]);
    expect((await listRoomsWithApprovals(deps, owner)).find((room) => room.id === roomId)).toMatchObject({
      agentWorking: false,
    });
  } finally {
    await Promise.all([stop(), stopChannel()]);
  }
});
