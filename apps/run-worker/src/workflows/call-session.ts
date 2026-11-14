import { CALL_ENDED_SIGNAL, CALL_LINE_SIGNAL, type CallSessionStart } from "@agora/contracts";
import {
  ActivityFailure,
  CancellationScope,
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
const { abandonUnjoinedBots, reconcileCall } = proxyActivities<ReturnType<typeof createCallActivities>>({
  startToCloseTimeout: "30 seconds",
  retry: { maximumAttempts: 3 },
});
// The notes read the whole transcript: a long call takes a while, and a second try costs one more model call at most.
const { writeCallNotes } = proxyActivities<ReturnType<typeof createCallActivities>>({
  startToCloseTimeout: "3 minutes",
  retry: { maximumAttempts: 2 },
});
// Voice latency: one step waits for the reply (woken by the Room's notice of its post) and speaks it, instead of a
// poll every few seconds; its heartbeat brings the call's end to it.
const { speakCallReply } = proxyActivities<ReturnType<typeof createCallActivities>>({
  startToCloseTimeout: "150 seconds",
  heartbeatTimeout: "10 seconds",
  retry: { maximumAttempts: 2 },
});
const { giveUpCallRun } = proxyActivities<ReturnType<typeof createCallActivities>>({
  startToCloseTimeout: "30 seconds",
  retry: { maximumAttempts: 3 },
});

const lineSignal = defineSignal<[number]>(CALL_LINE_SIGNAL);
const endedSignal = defineSignal<[]>(CALL_ENDED_SIGNAL);

/** How long a reply may take before the call stops waiting for it: the moment has passed. */
const REPLY_WAIT_MS = 90_000;
/** The gate's wait for an unanswered question in a call (ADR-0117) is 10 s; a tick a little after it. */
const QUESTION_TICK_MS = 11_000;
/** The most lines taken at once after the agent spoke; each costs the gate a turn. */
const MAX_BATCH = 6;
/**
 * Voice latency, bug b: how long a line whose speaker is still talking waits for their next caption. Meet's speech
 * events come at once, its captions seconds later; a held line is taken anyway after this, and held only once.
 */
const HOLD_MS = 2_500;
/**
 * A bot that is not in the call this long after it was sent is taken out: Google refused it, nobody admitted it, or the
 * meeting never started. Without this, a bot that cannot get in keeps trying for many minutes.
 */
const JOIN_DEADLINE_MS = 4 * 60_000;
const SCHEDULED_JOIN_DEADLINE_MS = 12 * 60_000;
/** A call with no line for this long is checked against the meeting bot. */
const IDLE_MS = 15 * 60_000;

/**
 * #1043 (F4, F6): one workflow per call. It takes the call's lines one at a time, in the order of the Room's log: the
 * participation gate decides for every agent, and the winner's reply is spoken before the next lines are taken. The
 * lines that arrived meanwhile update every agent's state, but only the newest may start a run (an agent never answers
 * a moment that has passed), or an older one that called an agent by name, while no line of the batch started one
 * (bug a). A newest line whose speaker is still talking is held once, for their next caption (bug b). While a question
 * waits for an answer, a tick lets the gate see it went unanswered.
 */
export async function callSessionWorkflow(start: CallSessionStart, carried: number[] = []): Promise<void> {
  await session(start, carried);
  // However the call ended (a person, every bot leaving, a lost webhook found later), its notes are written once.
  await step(() => writeCallNotes(start));
}

async function session(start: CallSessionStart, carried: number[]): Promise<void> {
  const pending: number[] = [...carried];
  let ended = false;
  setHandler(lineSignal, (seq) => {
    pending.push(seq);
  });
  setHandler(endedSignal, () => {
    ended = true;
  });
  let questionPending = false;
  // The line held last, so it is never held twice.
  let held: number | null = null;
  // Only the first run of the workflow watches the join; one continued as new already did. A scheduled call counts
  // the deadline from its time.
  let joinChecked = carried.length > 0 || workflowInfo().continuedFromExecutionRunId !== undefined;
  // A scheduled call waits as long as the meeting bot waits for the host (10 min), and a little more.
  const joinBy = start.joinAt === undefined ? Date.now() + JOIN_DEADLINE_MS : start.joinAt + SCHEDULED_JOIN_DEADLINE_MS;
  while (!ended) {
    const nextTick = questionPending ? QUESTION_TICK_MS : IDLE_MS;
    const wait = joinChecked ? nextTick : Math.min(Math.max(0, joinBy - Date.now()), nextTick);
    const arrived = await condition(() => pending.length > 0 || ended, wait);
    if (ended) return;
    // Lines from one bot in the call do not stop the check of another one still trying to join.
    if (!joinChecked && Date.now() >= joinBy) {
      joinChecked = true;
      await step(() => abandonUnjoinedBots(start));
      // No bot got in: the call ended there, and so does its workflow.
      const after = await step(() => reconcileCall(start));
      if (after && !after.active) return;
      if (!arrived) continue;
    }
    if (!arrived && !questionPending) {
      // A long silence: ask the meeting bot where the bots are, in case a webhook was lost; end when the call did.
      const reconciled = await step(() => reconcileCall(start));
      if (reconciled && !reconciled.active) return;
      continue;
    }
    // Only the newest lines are taken: older ones were moments that passed while the agent was speaking.
    const batch = [...new Set(pending.splice(0))].sort((a, b) => a - b).slice(-MAX_BATCH);
    const turn = await step(() => takeBatch(start, batch, held));
    if (turn?.kind === "hold") {
      const seq = batch.at(-1) ?? null;
      held = seq;
      await condition(() => pending.length > 0 || ended, HOLD_MS);
      if (seq !== null) pending.unshift(seq);
      continue;
    }
    questionPending = turn?.kind === "listen" && turn.questionPending;
    if (turn?.kind === "speak") await speak(start, turn, () => ended);
    if (workflowInfo().continueAsNewSuggested || workflowInfo().historyLength > 3000) {
      await continueAsNew<typeof callSessionWorkflow>(start, pending.splice(0));
      return;
    }
  }
}

/**
 * The gate for each line of the batch, oldest first. The first line that starts a run (the newest, or an older one that
 * called an agent by name) is the turn's; the lines after it only move the agents' state. The newest may be held.
 */
async function takeBatch(start: CallSessionStart, batch: number[], held: number | null) {
  if (batch.length === 0) return takeCallTurn({ ...start, seq: null, mayStart: true });
  let spoke: Awaited<ReturnType<typeof takeCallTurn>> | undefined;
  let last: Awaited<ReturnType<typeof takeCallTurn>> | undefined;
  for (const [index, seq] of batch.entries()) {
    const newest = index === batch.length - 1;
    last = await takeCallTurn({
      ...start,
      seq,
      mayStart: newest && spoke === undefined,
      mayStartIfCalled: spoke === undefined,
      mayHold: newest && spoke === undefined && seq !== held,
    });
    if (last.kind === "hold") return last;
    if (last.kind === "speak" && spoke === undefined) spoke = last;
  }
  return spoke ?? last;
}

/**
 * Waits for the run's reply and speaks it, in one step that waits until the deadline: the activity is woken by the
 * Room's notice of the post. The call's end cancels the wait. A reply still not there at the deadline is given up:
 * its run is stopped, so it does not hold its agent's place in the Room's schedule for the next turn (bug c).
 */
async function speak(start: CallSessionStart, turn: { callAgentId: string; runId: string }, ended: () => boolean) {
  const replyBy = Date.now() + REPLY_WAIT_MS;
  const scope = new CancellationScope();
  const waiting = scope.run(() => step(() => speakCallReply({ ...start, ...turn, replyBy })));
  const spoken = await Promise.race([waiting, condition(ended).then(() => "ended" as const)]);
  if (spoken === "ended") {
    scope.cancel();
    await waiting.catch(() => undefined);
    return;
  }
  if (spoken?.status === "working") {
    log.info("Call reply given up", { waitedMs: REPLY_WAIT_MS });
    await step(() => giveUpCallRun({ ...start, runId: turn.runId }));
    return;
  }
  if (spoken?.status === "spoken") await sleep(spoken.durationMs);
}

/** A step that fails is skipped, not the call: the next line is a new moment. Undefined when it failed. */
async function step<T>(run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    if (isCancellation(error) || !(error instanceof ActivityFailure)) throw error;
    log.warn("Call step failed", { reason: "activity_failed" });
    return undefined;
  }
}
