import { expect, it } from "vitest";
import type { Clock } from "../../platform/clock.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { personIn } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { listRoomEvents } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { listReplyRuns } from "./list-reply-runs.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

// #666: the run behind each agent's reply, for the header of the reply: how long it took, how many steps, and whether
// the reader may open it in Manage → Runs; never why a run failed (ADR-0040) nor what a Tool answered.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

/** A clock the test moves forward, so the run has a duration. */
function movingClock(): Clock & { advance: (ms: number) => void } {
  let now = Date.parse("2026-01-01T10:00:00.000Z");
  return { now: () => new Date(now), advance: (ms) => (now += ms) };
}

/** Ada's Room with Atlas, whose run answers her request after 12 s, and the seq of its reply. */
async function answered() {
  const clock = movingClock();
  const deps = makeTestDeps({ clock });
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  clock.advance(12_000);
  const posted = await postRunReply(deps, owner, { runId: run.runId, text: "Friday." });
  if (!posted.ok) throw new Error(posted.error.code);
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const replySeq = log.ok ? log.value.events.find((event) => event.author.type === "agent")?.seq : undefined;
  if (replySeq === undefined) throw new Error("no reply was posted");
  return { deps, owner, roomId, requestSeq, replySeq, runId: run.runId };
}

// fails if: a reply is not tied to its run, the duration is not the run's, or a seq that is no reply gets a run
it("gives each agent's reply its run, how long it took and its steps; a person's message gets none", async () => {
  const { deps, owner, roomId, requestSeq, replySeq, runId } = await answered();

  const read = await listReplyRuns(deps, owner, { roomId, seqs: [requestSeq, replySeq] });

  expect(read).toEqual({
    ok: true,
    value: [{ seq: replySeq, runId, durationMs: 12_000, steps: 0, canSeeRun: true, toolCalls: [] }],
  });
});

// fails if: a member of the Room is offered the run in Manage, which only an Owner sees
it("only the Owner may open the run in Manage → Runs", async () => {
  const { deps, owner, roomId, replySeq } = await answered();
  const member = await memberOfRoom(deps, owner, roomId, bea);

  const read = await listReplyRuns(deps, member, { roomId, seqs: [replySeq] });

  expect(read.ok && read.value.map((reply) => reply.canSeeRun)).toEqual([false]);
});

// fails if: someone outside the Room, in the workspace or in another one, reads the runs of its replies
it("whoever does not read the Room, in the workspace or another one, gets room_not_found", async () => {
  const { deps, owner, roomId, replySeq } = await answered();
  const outsider = await personIn(deps, owner.workspaceId, cid, "member");
  const other = await roomWithAgent(deps, bob);

  const refused = await Promise.all([
    listReplyRuns(deps, outsider.auth, { roomId, seqs: [replySeq] }),
    listReplyRuns(deps, other.owner, { roomId, seqs: [replySeq] }),
  ]);

  expect(refused.map((read) => (read.ok ? "ok" : read.error.code))).toEqual(["room_not_found", "room_not_found"]);
});
