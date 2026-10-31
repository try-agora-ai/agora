import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { personIn } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { entryAccess } from "../library/index.ts";
import { addRoomMember, changeMemberRole, createRoom, listRoomEvents, postMessage } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { dismissRun } from "./dismiss-run.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { listRunsNeedingAttention } from "./list-runs-needing-attention.ts";
import { queueRuns } from "./queue-runs.ts";

// #20: the Room's line of a run that stopped or failed stays until who asked for it or an admin dismisses it, for
// everyone in the Room (founder's decision on #103).

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** Ada's Room with Atlas, Bea and Cid as members; Bea asked Atlas, and her run ended with `outcome`. */
async function beaRunEnded(deps: TestDeps, outcome: "step_limit" | "model_unavailable" | "agent_not_in_room") {
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const member = async (account: typeof bea) => {
    const person = await personIn(deps, owner.workspaceId, account, "member");
    const added = await addRoomMember(
      deps,
      owner,
      { roomId, eventId: randomUUID(), userId: person.auth.userId },
      entryAccess,
    );
    if (!added.ok) throw new Error(added.error.code);
    return person.auth;
  };
  const beaAuth = await member(bea);
  const cidAuth = await member(cid);
  const asked = await postMessage(deps, beaAuth, { roomId, eventId: randomUUID(), text: "@Atlas sum it up" });
  if (!asked.ok) throw new Error(asked.error.code);
  const [run] = await queueRuns(deps, beaAuth, { roomId, triggerSeq: asked.value.event.seq, agentIds: [agentId] });
  const runId = run?.runId ?? "";
  await changeRunState(deps, beaAuth, { runId, status: "working" });
  await endRunWithoutReply(deps, beaAuth, { runId, outcome });
  return { owner, bea: beaAuth, cid: cidAuth, roomId, agentId, runId, triggerSeq: asked.value.event.seq };
}

/** The dismissals in the Room's log, as who dismissed which run. */
async function dismissals(deps: TestDeps, reader: AuthContext, roomId: string) {
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "run.dismissed" && event.author.type === "user"
      ? [{ by: event.author.id, runId: event.payload.runId, agentId: event.payload.agentId }]
      : [],
  );
}

async function attention(deps: TestDeps, reader: AuthContext, roomId: string) {
  const listed = await listRunsNeedingAttention(deps, reader, { roomId });
  if (!listed.ok) throw new Error(listed.error.code);
  return listed.value;
}

// fails if: a run that stopped or failed is not listed for whoever opens the Room, with who asked (and not why,
// #233), or stays listed once its line was dismissed; or a repeated dismissal writes again
it("who asked dismisses the line of a run that failed: once in the log, and no longer listed for anyone", async () => {
  const deps = makeTestDeps();
  const {
    owner,
    bea: beaAuth,
    cid: cidAuth,
    roomId,
    agentId,
    runId,
    triggerSeq,
  } = await beaRunEnded(deps, "model_unavailable");
  const listedBefore = await attention(deps, cidAuth, roomId);
  const eventId = randomUUID();

  const first = await dismissRun(deps, beaAuth, { roomId, runId, eventId });
  const resent = await dismissRun(deps, beaAuth, { roomId, runId, eventId });

  expect(listedBefore).toEqual([
    {
      runId,
      agentId,
      triggerSeq,
      requestedBy: beaAuth.userId,
      status: "failed",
      canDismiss: false,
      canRetry: false,
      canSeeRun: false,
      canEditAgent: false,
    },
  ]);
  expect(first).toEqual({ ok: true, value: { dismissed: true } });
  expect(resent).toEqual({ ok: true, value: { dismissed: false } });
  expect(await dismissals(deps, owner, roomId)).toEqual([{ by: beaAuth.userId, runId, agentId }]);
  expect(await attention(deps, cidAuth, roomId)).toEqual([]);
});

// fails if: an admin of the Room cannot dismiss someone else's run, or a second dismissal by another person writes a
// second event
it("an admin dismisses the line of a member's run; dismissing it again later writes nothing", async () => {
  const deps = makeTestDeps();
  const { owner, bea: beaAuth, roomId, runId } = await beaRunEnded(deps, "step_limit");

  const byAdmin = await dismissRun(deps, owner, { roomId, runId, eventId: randomUUID() });
  const byBeaLater = await dismissRun(deps, beaAuth, { roomId, runId, eventId: randomUUID() });

  expect(byAdmin).toEqual({ ok: true, value: { dismissed: true } });
  expect(byBeaLater).toEqual({ ok: true, value: { dismissed: false } });
  expect((await dismissals(deps, owner, roomId)).map((dismissal) => dismissal.by)).toEqual([owner.userId]);
});

// fails if: a member who did not ask for the run, nor is an admin, dismisses the line for everyone
it("a member who did not ask and is not an admin cannot dismiss it, and the run stays listed", async () => {
  const deps = makeTestDeps();
  const { owner, cid: cidAuth, roomId, runId } = await beaRunEnded(deps, "model_unavailable");

  const refused = await dismissRun(deps, cidAuth, { roomId, runId, eventId: randomUUID() });

  expect(refused).toEqual({ ok: false, error: { code: "cannot_dismiss_run" } });
  expect(await dismissals(deps, owner, roomId)).toEqual([]);
  expect(await attention(deps, owner, roomId)).toHaveLength(1);
});

// fails if: a member made admin after the run ended still cannot dismiss it: the role is read when dismissing
it("a member made admin of the Room may then dismiss it", async () => {
  const deps = makeTestDeps();
  const { owner, cid: cidAuth, roomId, runId } = await beaRunEnded(deps, "model_unavailable");
  const promoted = await changeMemberRole(deps, owner, {
    roomId,
    eventId: randomUUID(),
    userId: cidAuth.userId,
    role: "admin",
  });
  if (!promoted.ok) throw new Error(promoted.error.code);

  const dismissed = await dismissRun(deps, cidAuth, { roomId, runId, eventId: randomUUID() });

  expect(dismissed).toEqual({ ok: true, value: { dismissed: true } });
});

// fails if: a run that posted, or ended done without posting, has a line to dismiss
it("a run that ended done cannot be dismissed, and is not listed", async () => {
  const deps = makeTestDeps();
  const { bea: beaAuth, roomId, runId } = await beaRunEnded(deps, "agent_not_in_room");

  const refused = await dismissRun(deps, beaAuth, { roomId, runId, eventId: randomUUID() });

  expect(refused).toEqual({ ok: false, error: { code: "run_not_dismissable" } });
  expect(await attention(deps, beaAuth, roomId)).toEqual([]);
});

// fails if: a person of another workspace learns the run or the Room exists, or dismisses it
it("a person of another workspace gets room_not_found for both, and nothing is written", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await beaRunEnded(deps, "model_unavailable");
  const globex = await roomWithAgent(deps, linus);

  const dismissed = await dismissRun(deps, globex.owner, { roomId, runId, eventId: randomUUID() });
  const listed = await listRunsNeedingAttention(deps, globex.owner, { roomId });

  expect(dismissed).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(listed).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(await attention(deps, owner, roomId)).toHaveLength(1);
});

// fails if: the list of one Room carries the runs of another Room of the same workspace
it("the runs listed are only those of the Room asked for", async () => {
  const deps = makeTestDeps();
  const first = await beaRunEnded(deps, "step_limit");
  const second = await createRoom(deps, first.owner, { name: "Launch" });
  if (!second.ok) throw new Error(second.error.code);

  expect(await attention(deps, first.owner, second.value.id)).toEqual([]);
  expect((await attention(deps, first.owner, first.roomId)).map((run) => run.runId)).toEqual([first.runId]);
});
