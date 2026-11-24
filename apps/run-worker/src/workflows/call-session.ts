import { CALL_ENDED_SIGNAL, CALL_LINE_SIGNAL, CALL_SPEECH_ENDED_SIGNAL, type CallSessionStart } from "@agora/contracts";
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
const { takeCallTurn, giveUpCallRun } = proxyActivities<ReturnType<typeof createCallActivities>>({
  startToCloseTimeout: "20 seconds",
  retry: { maximumAttempts: 2 },
});
// The notes read the whole transcript: a long call takes a while, and a second try costs one more model call at most.
const { writeCallNotes } = proxyActivities<ReturnType<typeof createCallActivities>>({
  startToCloseTimeout: "3 minutes",
  retry: { maximumAttempts: 2 },
});
// Each step waits for the reply up to `REPLY_STEP_MS`, woken by the Room's notice of the post.
const { speakCallReply } = proxyActivities<ReturnType<typeof createCallActivities>>({
  startToCloseTimeout: "45 seconds",
  retry: { maximumAttempts: 2 },
});

/** #1307: the line's seq and, when the API read it, the userIds the media server had in the call. */
const lineSignal = defineSignal<[number, string[]?]>(CALL_LINE_SIGNAL);
const speechEndedSignal = defineSignal<[string]>(CALL_SPEECH_ENDED_SIGNAL);
const endedSignal = defineSignal<[]>(CALL_ENDED_SIGNAL);

/** How long a reply may take before the call stops waiting for it: the moment has passed. */
const REPLY_WAIT_MS = 90_000;
/** How long one step waits for the reply; the call's end is seen between steps. */
const REPLY_STEP_MS = 20_000;
/** The tick of a question waiting for an answer when the turn did not say when it falls due (#1307: it does). */
const QUESTION_TICK_MS = 11_000;
/** The most lines taken at once after the agent spoke; each costs the gate a turn. */
const MAX_BATCH = 6;
/**
 * #1338: the longest a call's notes paused out of credits wait between two asks. The wait starts where the step says
 * and doubles up to this, so a workspace out of credits for months adds a handful of events a day to the history, and
 * its notes are written within the hour once credits came in.
 */
const NOTES_CREDIT_MAX_WAIT_MS = 60 * 60_000;

/**
 * #1043 (F4, F6), #1217: one workflow per call inside a Room. It takes the call's lines one at a time, in the order of
 * the Room's log: the participation gate decides for every agent (ADR-0117: called by name wins, the others raise
 * their hand), and the winner's reply is handed to the voice bridge and said before the next lines are taken: one
 * agent speaks at a time. The lines that arrived meanwhile update every agent's state, but only the newest may start a
 * run: an agent never answers a moment that has passed. A person who talks over the agent cuts it in the bridge, which
 * ends the wait at once. While a question waits for an answer, a tick lets the gate see it went unanswered.
 */
/**
 * #1307: what continue-as-new carries besides the lines: who was in the call with each (null: not read), and with the
 * newest line taken; and a question still waiting, with when to look at it again.
 */
type CarriedState = {
  presence?: Array<[number, string[] | null]>;
  lastPeople?: string[];
  questionPending?: boolean;
  tickMs?: number;
};

export async function callSessionWorkflow(
  start: CallSessionStart,
  carried: number[] = [],
  carriedState: CarriedState = {},
): Promise<void> {
  await session(start, carried, carriedState);
  // However the call ended (a person, the media server closing its room), its notes are written once.
  let notes = await step(() => writeCallNotes(start));
  // #1338: no `patched()`: a history from before this answer never holds `out_of_credits`, so it replays unchanged.
  let wait = 0;
  while (notes?.status === "out_of_credits") {
    wait = Math.min(Math.max(wait * 2, notes.retryInMs), NOTES_CREDIT_MAX_WAIT_MS);
    await sleep(wait);
    notes = await step(() => writeCallNotes(start));
  }
}

async function session(start: CallSessionStart, carried: number[], carriedState: CarriedState): Promise<void> {
  const pending: number[] = [...carried];
  /** The lines already taken: a line told again (the bridge sent its turn again) is not a new moment. */
  const taken = new Set<number>();
  /** The runs whose reply the bridge finished saying. */
  const said = new Set<string>();
  let ended = false;
  /**
   * #1307: who the media server had in the call with each line not yet taken, by seq; a line told without it (the media
   * server did not answer) has none, and its turn counts who spoke. The first telling of a line wins: one told again
   * carries a later reading, not that moment's.
   */
  const presence = new Map<number, string[] | null>(carriedState.presence ?? []);
  /** Who was in the call with the newest line taken: a tick has no line of its own. */
  let lastPeople: string[] | undefined = carriedState.lastPeople;
  setHandler(lineSignal, (seq, inCall) => {
    pending.push(seq);
    if (!taken.has(seq) && !presence.has(seq)) presence.set(seq, inCall ?? null);
  });
  setHandler(speechEndedSignal, (runId) => {
    said.add(runId);
  });
  setHandler(endedSignal, () => {
    ended = true;
  });
  let questionPending = carriedState.questionPending ?? false;
  let tickMs = carriedState.tickMs ?? QUESTION_TICK_MS;
  while (!ended) {
    const woken = () => pending.length > 0 || ended;
    let arrived = true;
    if (questionPending) arrived = await condition(woken, tickMs);
    else await condition(woken);
    if (ended) return;
    if (!arrived && !questionPending) continue;
    // Only the newest lines are taken: older ones were moments that passed while the agent was speaking.
    const fresh = [...new Set(pending.splice(0))].filter((seq) => !taken.has(seq));
    for (const seq of fresh) taken.add(seq);
    if (fresh.length === 0 && arrived) continue;
    const batch = fresh.sort((a, b) => a - b).slice(-MAX_BATCH);
    const peopleOf = new Map(fresh.map((seq) => [seq, presence.get(seq)]));
    for (const seq of fresh) presence.delete(seq);
    if (batch.length > 0) lastPeople = peopleOf.get(batch[batch.length - 1] ?? -1) ?? undefined;
    const turn = await step(async () => {
      let last: Awaited<ReturnType<typeof takeCallTurn>> | undefined;
      const withPeople = (people: string[] | null | undefined) => (people ? { people } : {});
      if (batch.length === 0) return takeCallTurn({ ...start, ...withPeople(lastPeople), seq: null, mayStart: true });
      for (const [index, seq] of batch.entries()) {
        const mayStart = index === batch.length - 1;
        last = await takeCallTurn({ ...start, ...withPeople(peopleOf.get(seq)), seq, mayStart });
      }
      return last;
    });
    questionPending = turn?.kind === "listen" && turn.questionPending;
    tickMs = (turn?.kind === "listen" && turn.waitMs) || QUESTION_TICK_MS;
    if (turn?.kind === "speak") await speak(start, turn, said, () => ended);
    if (workflowInfo().continueAsNewSuggested || workflowInfo().historyLength > 3000) {
      const next = pending.splice(0);
      const known: Array<[number, string[] | null]> = [];
      for (const seq of next) {
        const people = presence.get(seq);
        if (people !== undefined) known.push([seq, people]);
      }
      await continueAsNew<typeof callSessionWorkflow>(start, next, {
        presence: known,
        ...(lastPeople !== undefined && { lastPeople }),
        questionPending,
        tickMs,
      });
      return;
    }
  }
}

/**
 * Waits for the run's reply, hands it to the voice bridge, and waits until the bridge says it ended (to the end, cut
 * by a person, or not said), at most as long as the reply lasts and a margin. A reply still not there at the deadline
 * is given up: its run is stopped, so it does not hold the agent's place in the Room's schedule.
 */
async function speak(
  start: CallSessionStart,
  turn: { callAgentId: string; runId: string },
  said: Set<string>,
  ended: () => boolean,
) {
  const until = Date.now() + REPLY_WAIT_MS;
  while (Date.now() < until && !ended()) {
    const replyBy = Math.min(until, Date.now() + REPLY_STEP_MS);
    const spoken = await step(() => speakCallReply({ ...start, ...turn, replyBy }));
    if (spoken === undefined || spoken.status === "ended") return;
    if (spoken.status === "handed") {
      await condition(() => said.has(turn.runId) || ended(), spoken.maxMs);
      return;
    }
  }
  if (!ended()) await step(() => giveUpCallRun({ ...start, runId: turn.runId }));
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
