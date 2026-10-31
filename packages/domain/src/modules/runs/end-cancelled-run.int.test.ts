import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { listRoomEvents } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { dismissRun } from "./dismiss-run.ts";
import { endCancelledRun } from "./end-cancelled-run.ts";
import { listRunsNeedingAttention } from "./list-runs-needing-attention.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

// #37: a run whose workflow was cancelled while it worked posts what its agent had written, with the fixed notice,
// or nothing, and ends cancelled.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** Ada's Room with Atlas, her request in Portuguese and its run working. */
async function adaAsked(deps: TestDeps) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas resume a reunião");
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!queued) throw new Error("no run was queued");
  const working = await changeRunState(deps, owner, { runId: queued.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  return { owner, roomId, agentId, runId: queued.runId, requestSeq };
}

/** The Room's log after the request, as `reader` sees it: the agent's messages and the run's states. */
async function logOf(deps: TestDeps, reader: AuthContext, roomId: string) {
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event): Record<string, unknown>[] => {
    if (event.type === "message.posted" && event.author.type === "agent") return [{ ...event.payload }];
    if (event.type === "run.state_changed") {
      const { runId: _run, agentId: _agent, triggerSeq: _trigger, ...state } = event.payload;
      return [state];
    }
    return [];
  });
}

// fails if: a cancelled run's text is posted twice when the step repeats (a retried activity), or without the notice
it("the text of a cancelled run, ended twice, enters the Room once with the notice in English", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, requestSeq } = await adaAsked(deps);

  const first = await endCancelledRun(deps, owner, { runId, text: "Na reunião decidimos" });
  const second = await endCancelledRun(deps, owner, { runId, text: "Na reunião decidimos" });

  expect(first).toEqual({ ok: true, value: { outcome: "partial_posted", resent: false } });
  expect(second).toEqual({ ok: true, value: { outcome: "partial_posted", resent: true } });
  expect(await logOf(deps, owner, roomId)).toEqual([
    { status: "queued" },
    { status: "working" },
    { text: "Na reunião decidimos\n\nAtlas was stopped before finishing.", replyToSeq: requestSeq, agentVersion: 1 },
    { status: "cancelled", reason: "partial_posted", requestedBy: owner.userId },
  ]);
  expect(await listRunsNeedingAttention(deps, owner, { roomId })).toEqual({ ok: true, value: [] });
});

// fails if: a run cancelled before writing anything posts an empty message, or its line is not listed and cannot be
// dismissed like the lines of #20
it("a cancelled run with only blanks posts nothing, and its line is listed until it is dismissed", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId, requestSeq } = await adaAsked(deps);

  const ended = await endCancelledRun(deps, owner, { runId, text: " \n " });

  expect(ended).toEqual({ ok: true, value: { outcome: "nothing_posted", resent: false } });
  expect(await logOf(deps, owner, roomId)).toEqual([
    { status: "queued" },
    { status: "working" },
    { status: "cancelled", reason: "nothing_posted", requestedBy: owner.userId },
  ]);
  expect(await listRunsNeedingAttention(deps, owner, { roomId })).toEqual({
    ok: true,
    value: [
      {
        runId,
        agentId,
        triggerSeq: requestSeq,
        requestedBy: owner.userId,
        status: "cancelled",
        reason: "nothing_posted",
        canDismiss: true,
        canRetry: false,
        canSeeRun: false,
        canEditAgent: false,
      },
    ],
  });
  const dismissed = await dismissRun(deps, owner, { roomId, runId, eventId: crypto.randomUUID() });
  expect(dismissed).toEqual({ ok: true, value: { dismissed: true } });
  expect(await listRunsNeedingAttention(deps, owner, { roomId })).toEqual({ ok: true, value: [] });
});

// fails if: a cancellation that arrives after the reply was posted moves the run, or posts the text again
it("a run whose reply was already posted stays done when its cancellation comes after", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, requestSeq } = await adaAsked(deps);
  await postRunReply(deps, owner, { runId, text: "Resumo completo." });

  const ended = await endCancelledRun(deps, owner, { runId, text: "Resumo" });

  expect(ended).toEqual({ ok: true, value: { outcome: "posted", resent: true } });
  expect(await logOf(deps, owner, roomId)).toEqual([
    { status: "queued" },
    { status: "working" },
    { text: "Resumo completo.", replyToSeq: requestSeq, agentVersion: 1 },
    { status: "done" },
  ]);
});

// fails if: a person of another workspace can end, or learn of, a run of this one
it("a person of another workspace cannot end the run, and nothing is written", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await adaAsked(deps);
  const { auth: outsider } = await ownerOfNewWorkspace(deps, linus);

  const ended = await endCancelledRun(deps, outsider, { runId, text: "vazou" });

  expect(ended).toEqual({ ok: false, error: { code: "run_not_found" } });
  expect(await logOf(deps, owner, roomId)).toEqual([{ status: "queued" }, { status: "working" }]);
});
