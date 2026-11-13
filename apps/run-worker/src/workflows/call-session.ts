import { CALL_ENDED_SIGNAL, CALL_LINE_SIGNAL, type CallSessionStart } from "@agora/contracts";
import {
  ActivityFailure,
  condition,
  continueAsNew,
  defineSignal,
  isCancellation,
  log,
  proxyActivities,
  setHandler,
  sleep,
  workflowInfo,
} from "@temporalio/workflow";
import type { createCallActivities } from "../activities/calls.ts";

// A turn decides fast (rules, then one classifier call that fails closed at 4 s); one retry covers a lost worker.
const { takeCallTurn } = proxyActivities<ReturnType<typeof createCallActivities>>({
  startToCloseTimeout: "20 seconds",
  retry: { maximumAttempts: 2 },
});
const { speakCallReply } = proxyActivities<ReturnType<typeof createCallActivities>>({
  startToCloseTimeout: "45 seconds",
  retry: { maximumAttempts: 2 },
});

const lineSignal = defineSignal<[number]>(CALL_LINE_SIGNAL);
const endedSignal = defineSignal<[]>(CALL_ENDED_SIGNAL);

/** How long a reply may take before the call stops waiting for it: the moment has passed. */
const REPLY_WAIT_MS = 90_000;
const REPLY_POLL_MS = 700;
/** The gate's wait for an unanswered question in a call (ADR-0117) is 10 s; a tick a little after it. */
const QUESTION_TICK = "11 seconds";
/** A call with no line for this long lets its workflow end; the next line starts it again. */
const IDLE = "30 minutes";

/**
 * #1043 (F4, F6): one workflow per call. It takes the call's lines one at a time, in the order of the Room's log: the
 * participation gate decides for every agent, and the winner's reply is spoken before the next lines are taken. The
 * lines that arrived meanwhile update every agent's state, but only the newest may start a run: an agent never answers
 * a moment that has passed. While a question waits for an answer, a tick lets the gate see it went unanswered.
 */
export async function callSessionWorkflow(start: CallSessionStart, carried: number[] = []): Promise<void> {
  const pending: number[] = [...carried];
  let ended = false;
  setHandler(lineSignal, (seq) => {
    pending.push(seq);
  });
  setHandler(endedSignal, () => {
    ended = true;
  });
  let questionPending = false;
  while (!ended) {
    const arrived = await condition(() => pending.length > 0 || ended, questionPending ? QUESTION_TICK : IDLE);
    if (ended) return;
    if (!arrived && !questionPending) return;
    // A turn or a reply that fails is skipped, not the call: the next line is a new moment.
    try {
      const batch = [...new Set(pending.splice(0))].sort((a, b) => a - b);
      let turn: Awaited<ReturnType<typeof takeCallTurn>> | undefined;
      if (batch.length === 0) {
        turn = await takeCallTurn({ ...start, seq: null, mayStart: true });
      } else {
        for (const [index, seq] of batch.entries()) {
          turn = await takeCallTurn({ ...start, seq, mayStart: index === batch.length - 1 });
        }
      }
      questionPending = turn?.kind === "listen" && turn.questionPending;
      if (turn?.kind === "speak") {
        for (let waited = 0; waited < REPLY_WAIT_MS && !ended; waited += REPLY_POLL_MS) {
          const spoken = await speakCallReply({ ...start, callAgentId: turn.callAgentId, runId: turn.runId });
          if (spoken.status === "working") {
            await sleep(REPLY_POLL_MS);
            continue;
          }
          if (spoken.status === "spoken") await sleep(spoken.durationMs);
          break;
        }
      }
    } catch (error) {
      if (isCancellation(error) || !(error instanceof ActivityFailure)) throw error;
      log.warn("Call turn failed", { reason: "activity_failed" });
      questionPending = false;
    }
    if (workflowInfo().continueAsNewSuggested || workflowInfo().historyLength > 3000) {
      await continueAsNew<typeof callSessionWorkflow>(start, pending.splice(0));
    }
  }
}
