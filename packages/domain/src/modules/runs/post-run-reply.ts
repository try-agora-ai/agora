import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { appendEvent, stopAgentWriting } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { checkBeforePost } from "./check-before-post.ts";
import { runMayAnswer } from "./run-access.ts";
import { replyEventId, stateEventId } from "./run-event-id.ts";
import { findRun, type RunOutcome, type RunRecord, transitionRun } from "./runs.repo.ts";

type PostDeps = Pick<Deps, "db" | "redis" | "clock" | "logger">;
type PostRunReplyError = { code: "run_not_found" } | { code: "run_not_in_state" };

/** The run is done: what it ended with, and whether an earlier call had already ended it. */
type Posted = { outcome: RunOutcome; resent: boolean };

/**
 * #19, items 3 to 5: the reply held in the run enters the Room. It goes through `checkBeforePost`, the only way an
 * agent's reply is posted, then becomes one `message.posted` of the agent pointing at the request (`replyToSeq`), at
 * the end of the Room's log; only then is the run done. The message and the run's move to done commit together, and
 * the event id comes from the run's id, so a repeated post (a retried activity, a worker that died after the commit)
 * writes nothing again and answers `resent`. When the person who asked can no longer read the Room, or the agent
 * left it, the run ends without posting and says why (orchestrator's decision on #19). Ends the agent's writing.
 */
export async function postRunReply(
  deps: PostDeps,
  auth: AuthContext,
  input: { runId: string; text: string },
): Promise<Result<Posted, PostRunReplyError>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  if (run.status === "queued") return err({ code: "run_not_in_state" });
  let resent = true;
  if (run.status === "working") {
    if (checkBeforePost(run, { text: input.text }) === "hold") return endRun(deps, auth, run, "held");
    const posted = await appendEvent<PostRunReplyError | { code: "requester_lost_access" | "agent_not_in_room" }>(
      deps,
      auth,
      {
        roomId: run.roomId,
        eventId: replyEventId(run.id),
        type: "message.posted",
        author: { type: "agent", id: run.agentId },
        // No mentions: an agent's message calls no agent (epic #1).
        payload: { text: input.text, replyToSeq: run.triggerSeq },
      },
      {
        // Under the Room's lock: a person removed or an agent taken out at the same time is either still there for
        // the whole post or already gone.
        authorize: (tx) => runMayAnswer({ db: tx, logger: deps.logger }, auth, run),
        change: async (tx) => {
          const moved = await transitionRun(tx, auth, {
            runId: run.id,
            from: "working",
            to: "done",
            at: deps.clock.now(),
            outcome: "posted",
          });
          return moved ? ok(undefined) : err({ code: "run_not_in_state" });
        },
      },
    );
    if (posted.ok) resent = posted.value.resent;
    else {
      switch (posted.error.code) {
        case "requester_lost_access":
        case "agent_not_in_room":
          return endRun(deps, auth, run, posted.error.code);
        // Another post of the same run moved it first: it is done, as read below.
        case "run_not_in_state":
          break;
        // The Room is never deleted (ADR-0024), the run points at it, and the event id is the run's own.
        case "room_not_found":
        case "event_id_conflict":
        case "run_not_found":
          throw new Error(`A run's reply could not be written: ${posted.error.code}`);
        default:
          throw new Error(`A refusal this code does not know: ${JSON.stringify(posted.error satisfies never)}`);
      }
    }
  }
  const done = await findRun(deps.db, auth, run.id);
  if (done?.status !== "done" || done.outcome === null) throw new Error("A posted run is not done");
  if (done.outcome !== "posted") return ok({ outcome: done.outcome, resent: true });
  await recordDone(deps, auth, run);
  if (resent) {
    // The source of the counter of repeated posts absorbed by the idempotency (#19, observability).
    deps.logger.info("run reply post repeated", { runId: toPublicId("run", run.id) });
  } else {
    // ADR-0014: ids and timings, never the reply. The source of the metric of the time from the mention to the post.
    deps.logger.info("run reply posted", {
      runId: toPublicId("run", run.id),
      roomId: toPublicId("room", run.roomId),
      agentId: toPublicId("agent", run.agentId),
      mentionToPostMs: Math.max(deps.clock.now().getTime() - run.createdAt.getTime(), 0),
    });
  }
  return ok({ outcome: "posted", resent });
}

/**
 * The `run.state_changed` done of a run whose reply was posted: the run's row moved with the message, and this is
 * the event every reader sees, written once whoever repeats it.
 */
async function recordDone(deps: PostDeps, auth: AuthContext, run: RunRecord): Promise<void> {
  const written = await appendEvent(
    deps,
    auth,
    {
      roomId: run.roomId,
      eventId: stateEventId(run.id, "done"),
      type: "run.state_changed",
      author: { type: "system" },
      payload: { runId: run.id, agentId: run.agentId, status: "done", triggerSeq: run.triggerSeq },
    },
    // The system records a change already made (ADR-0030).
    { authorize: async () => ok(undefined) },
  );
  if (!written.ok) throw new Error(`A run's done state could not be written: ${written.error.code}`);
  if (!written.value.resent) {
    deps.logger.info("run state changed", {
      runId: toPublicId("run", run.id),
      roomId: toPublicId("room", run.roomId),
      agentId: toPublicId("agent", run.agentId),
      status: "done",
      outcome: "posted",
    });
  }
  await stopAgentWriting(deps, { roomId: run.roomId, agentId: run.agentId, runId: run.id });
}

/**
 * The run ends without posting, and says why (#19): the reason is recorded in the run, never its content. Ends the
 * agent's writing. Repeating it answers how the run ended, `resent`.
 */
export async function endRunWithoutReply(
  deps: PostDeps,
  auth: AuthContext,
  input: { runId: string; outcome: "requester_lost_access" | "agent_not_in_room" },
): Promise<Result<Posted, PostRunReplyError>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  return endRun(deps, auth, run, input.outcome);
}

async function endRun(
  deps: PostDeps,
  auth: AuthContext,
  run: RunRecord,
  outcome: Exclude<RunOutcome, "posted">,
): Promise<Result<Posted, PostRunReplyError>> {
  const ended = await changeRunState(deps, auth, { runId: run.id, status: "done", outcome });
  if (!ended.ok && ended.error.code === "run_not_found") return err(ended.error);
  const done = await findRun(deps.db, auth, run.id);
  if (done?.status !== "done" || done.outcome === null) throw new Error("An ended run is not done");
  return ok({ outcome: done.outcome, resent: !ended.ok || done.outcome !== outcome });
}
