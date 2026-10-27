import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { collectionInRoom } from "../../testing/library.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { personIn } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { entryAccess, grantAccess, linkCollection, revokeAccess, unlinkCollection } from "../library/index.ts";
import { addRoomMember, createRoom, listRoomEvents, removeRoomMember } from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { endCancelledRun } from "./end-cancelled-run.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

// #305: G0 records on the run the version of the Room's permissions each generation begins with, and G5 posts its
// reply only while the Room is still at that version, comparing under the Room's lock.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const launch = {
  name: "Launch",
  source: { name: "Acme Notion", kind: "notion" as const },
  documents: [{ documentId: "page-launch-plan", title: "Launch plan", text: "We ship on Friday." }],
};

/** Ada's Room with Atlas and the Collection Launch, her request and its run working: the model's turn may begin. */
async function adaAsked(deps: TestDeps, account = ada) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, account);
  const { collectionId } = await collectionInRoom(deps, owner, roomId, launch);
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!queued) throw new Error("no run was queued");
  const working = await changeRunState(deps, owner, { runId: queued.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  return { owner, roomId, agentId, runId: queued.runId, collectionId };
}

/** The texts of the agents' messages in the Room, as `reader` sees them. */
async function agentTexts(deps: TestDeps, reader: AuthContext, roomId: string): Promise<string[]> {
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );
}

async function unlink(deps: TestDeps, owner: AuthContext, roomId: string, collectionId: string) {
  const unlinked = await unlinkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId });
  if (!unlinked.ok) throw new Error(unlinked.error.code);
}

// fails if: G0 does not read the Room's current version, or G5 compares nothing and posts a reply generated before the
// Room lost a Collection
it("a reply generated before an unlink is not posted, and the generation begun after it posts", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, collectionId } = await adaAsked(deps);

  const first = await beginGeneration(deps, owner, { runId });
  await unlink(deps, owner, roomId, collectionId);
  const stale = await postRunReply(deps, owner, { runId, text: "We ship on Friday." });
  const second = await beginGeneration(deps, owner, { runId });
  const posted = await postRunReply(deps, owner, { runId, text: "Nothing in the Room's Collections." });

  expect(first).toEqual({ ok: true, value: { permissionsVersion: 1 } });
  expect(stale).toEqual({ ok: false, error: { code: "permissions_changed" } });
  expect(second).toEqual({ ok: true, value: { permissionsVersion: 2 } });
  expect(posted).toEqual({ ok: true, value: { outcome: "posted", resent: false } });
  expect(await agentTexts(deps, owner, roomId)).toEqual(["Nothing in the Room's Collections."]);
  expect(deps.logger.lines.filter((line) => line.msg === "run redone after permissions changed")).toEqual([
    expect.objectContaining({
      runId: `run_${runId}`,
      roomId: `room_${roomId}`,
      runPermissionsVersion: 1,
      roomPermissionsVersion: 2,
    }),
  ]);
});

// fails if: the post compares the run's version, which the next generation's G0 moved, instead of the one its reply
// was generated with, so a late post of the older reply enters the Room
it("a late post of a reply carries its generation's version: after a newer generation began, it is not posted", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, collectionId } = await adaAsked(deps);

  const first = await beginGeneration(deps, owner, { runId });
  if (!first.ok) throw new Error(first.error.code);
  await unlink(deps, owner, roomId, collectionId);
  await beginGeneration(deps, owner, { runId });
  const late = await postRunReply(deps, owner, {
    runId,
    text: "We ship on Friday.",
    permissionsVersion: first.value.permissionsVersion,
  });

  expect(late).toEqual({ ok: false, error: { code: "permissions_changed" } });
  expect(await agentTexts(deps, owner, roomId)).toEqual([]);
});

// fails if: widening the Room's permissions during the generation lets the reply through
it("a Collection linked during the generation stops the reply too", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await adaAsked(deps);
  await beginGeneration(deps, owner, { runId });
  const { collectionId } = await collectionInRoom(deps, owner, roomId, { ...launch, name: "Pricing" });

  const post = await postRunReply(deps, owner, { runId, text: "We ship on Friday." });

  expect(collectionId).not.toBe("");
  expect(post).toEqual({ ok: false, error: { code: "permissions_changed" } });
  expect(await agentTexts(deps, owner, roomId)).toEqual([]);
});

// fails if: a change of the Room's people, or of someone's access, is taken for a change of its permissions
it("adding or removing a person, or revoking someone's access, during the generation still posts the reply", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, collectionId } = await adaAsked(deps);
  const member = await personIn(deps, owner.workspaceId, bea, "member");
  const granted = await grantAccess(deps, owner, { collectionId, userId: member.auth.userId });
  if (!granted.ok) throw new Error(granted.error.code);
  await beginGeneration(deps, owner, { runId });

  const added = await addRoomMember(
    deps,
    owner,
    { roomId, eventId: randomUUID(), userId: member.auth.userId },
    entryAccess,
  );
  const revoked = await revokeAccess(deps, owner, { collectionId, userId: member.auth.userId });
  const removed = await removeRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: member.auth.userId });
  const post = await postRunReply(deps, owner, { runId, text: "We ship on Friday." });

  expect([added.ok, revoked.ok, removed.ok]).toEqual([true, true, true]);
  expect(post).toEqual({ ok: true, value: { outcome: "posted", resent: false } });
  expect(await agentTexts(deps, owner, roomId)).toEqual(["We ship on Friday."]);
});

// fails if: the version is compared before the Room's lock, so an unlink that commits between the comparison and the
// insert lets the reply through
it("an unlink that takes the Room's lock before the post makes the post write nothing", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, collectionId } = await adaAsked(deps);
  await beginGeneration(deps, owner, { runId });

  const [unlinked, post] = await holdingRoom(roomId, async () => {
    const unlinking = await startAndWait(1, () => unlink(deps, owner, roomId, collectionId));
    const posting = await startAndWait(2, () => postRunReply(deps, owner, { runId, text: "We ship on Friday." }));
    return [unlinking.pending, posting.pending] as const;
  }).then((pending) => Promise.all(pending));

  expect(unlinked).toBeUndefined();
  expect(post).toEqual({ ok: false, error: { code: "permissions_changed" } });
  expect(await agentTexts(deps, owner, roomId)).toEqual([]);
});

// fails if: the gate's refusal ends the run, or a post repeated after the reply entered writes again
it("a post refused for the version leaves the run working, and a post repeated after the reply entered writes nothing", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, collectionId } = await adaAsked(deps);
  await beginGeneration(deps, owner, { runId });
  await unlink(deps, owner, roomId, collectionId);
  await postRunReply(deps, owner, { runId, text: "stale" });
  await beginGeneration(deps, owner, { runId });

  const posted = await postRunReply(deps, owner, { runId, text: "fresh" });
  const linked = await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId });
  const repeated = await postRunReply(deps, owner, { runId, text: "fresh" });

  expect(posted).toEqual({ ok: true, value: { outcome: "posted", resent: false } });
  expect(linked.ok).toBe(true);
  expect(repeated).toEqual({ ok: true, value: { outcome: "posted", resent: true } });
  expect(await agentTexts(deps, owner, roomId)).toEqual(["fresh"]);
});

// fails if: G0 reads the version of another Room, or of a Room of another workspace
it("a run reads the version of its own Room, never another one's, nor another workspace's", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await adaAsked(deps);
  const other = await createRoom(deps, owner, { name: "Pricing" });
  if (!other.ok) throw new Error(other.error.code);
  await collectionInRoom(deps, owner, other.value.id, { ...launch, name: "Pricing" });
  await collectionInRoom(deps, owner, other.value.id, { ...launch, name: "Roadmap" });
  const globex = await adaAsked(deps, linus);
  await unlink(deps, globex.owner, globex.roomId, globex.collectionId);
  await collectionInRoom(deps, globex.owner, globex.roomId, { ...launch, name: "Pricing" });

  const own = await beginGeneration(deps, owner, { runId });
  const across = await beginGeneration(deps, globex.owner, { runId });

  expect(own).toEqual({ ok: true, value: { permissionsVersion: 1 } });
  expect(across).toEqual({ ok: false, error: { code: "run_not_found" } });
  expect(await postRunReply(deps, owner, { runId, text: "mine" })).toEqual({
    ok: true,
    value: { outcome: "posted", resent: false },
  });
});

// fails if: the partial text of a run cancelled after the Room's permissions changed enters the Room, though it cannot
// be generated again
it("a run cancelled after an unlink posts none of what it had written, and ends with nothing posted", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, collectionId } = await adaAsked(deps);
  await beginGeneration(deps, owner, { runId });
  await unlink(deps, owner, roomId, collectionId);

  const ended = await endCancelledRun(deps, owner, { runId, text: "We ship on" });

  expect(ended).toEqual({ ok: true, value: { outcome: "nothing_posted", resent: false } });
  expect(await agentTexts(deps, owner, roomId)).toEqual([]);
});

// fails if: the Tool Gateway does not compare the version before a tool, so the generation goes on calling the model
// with what the Room no longer allows, or searches it
it("a change before a call to a tool stops the generation without calling the model again", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, collectionId } = await adaAsked(deps);
  await beginGeneration(deps, owner, { runId });
  const runtime = new FakeAgentRuntime().willCallTools(
    [
      { tool: "search_library", args: { query: "when do we ship" } },
      {
        tool: "search_library",
        args: { query: "when do we ship" },
        before: () => collectionInRoom(deps, owner, roomId, { ...launch, name: "Pricing" }).then(() => undefined),
      },
    ],
    () => "We ship on Friday.",
  );

  const generated = await generateRunReply({ ...deps, agentRuntime: runtime }, owner, {
    runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });

  expect(collectionId).not.toBe("");
  expect(generated.ok && generated.value.kind).toBe("permissions_changed");
  expect(runtime.modelCalls).toBe(2);
  expect(deps.libraryIndex.searches).toHaveLength(1);
});
