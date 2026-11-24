import { err, ok, type Result } from "../../platform/result.ts";
import { asksToBeQuiet, callsByName, isGreeting, isGroupQuestion, isQuestion } from "./addressing.ts";
import {
  callsSomeoneElse,
  type GateEffects,
  type RulesInput,
  type RulesRefusal,
  refuseSnapshot,
} from "./decide-by-rules.ts";
import { PROFILES } from "./profiles.ts";

// #1307: the voice's own rule (founder's decision, 2026-11-23: natural conversation). In a call, the rule of
// 2026-11-12 (an agent enters uncalled only with something concrete to add, ADR-0117) no longer applies; it stays the
// written chat's. The plain cases are decided here, in code and at no latency: alone with one person, the agent answers
// every line; called by name, it answers; a greeting to everyone, or a question to the group no person answered in
// `questionWaitMs`, gets an answer. Any other line, with two or more people, is the judge's (a model of the call, not the
// chat's classifier): talk between people, or to the agents without a name. A pure function: no database, no clock, no
// text in logs.

export type CallTurnInput = Pick<
  RulesInput,
  "workspaceId" | "roomId" | "now" | "agent" | "trigger" | "recent" | "state" | "proactivity"
> & {
  /** The names a line may call other than this agent's: the people of the call and the other agents in it. */
  participants: string[];
  /** How many people are in the call; one makes it a conversation between two. */
  peopleInCall: number;
  /** How long a question to the group waits for a person to answer it before an agent does. */
  questionWaitMs: number;
};

type CallTurnReason =
  | "addressed"
  | "asked_to_be_quiet"
  | "agent_author"
  | "silenced"
  | "proactivity_off"
  | "addressed_to_someone_else"
  | "one_to_one"
  | "greeting"
  | "question_pending"
  | "unanswered_question"
  | "open_line"
  | "nothing_pending";

/** `ask_judge`: only a model can tell whether the line is to the agents; the caller asks the judge once for the line. */
export type CallTurnDecision = {
  action: "silent" | "raise_hand" | "speak" | "ask_judge";
  reason: CallTurnReason;
  effects: GateEffects & { handRaised?: boolean };
};

export function decideCallTurn(input: CallTurnInput): Result<CallTurnDecision, RulesRefusal> {
  const refusal = refuseSnapshot(input);
  if (refusal !== null) return err(refusal);
  const { trigger, state, now } = input;
  const silenced = state.silencedUntil !== null && now < state.silencedUntil;

  if (trigger.kind === "tick") {
    if (silenced) return decided("silent", "silenced");
    if (input.proactivity === "off") return decided("silent", "proactivity_off");
    if (state.pendingQuestion === null) return decided("silent", "nothing_pending");
    if (now - state.pendingQuestion.askedAt < input.questionWaitMs) return decided("silent", "question_pending");
    // A due question gets one chance. One plainly to everyone is answered by rule; any other is the judge's, since its
    // "you" may have been the other person.
    const { seq } = state.pendingQuestion;
    const asked = input.recent.find((one) => one.seq === seq);
    if (asked !== undefined && isGroupQuestion(asked.text)) {
      return uncalled(input, "unanswered_question", { pendingQuestion: null });
    }
    return decided("ask_judge", "unanswered_question", { pendingQuestion: null });
  }

  const { line } = trigger;
  // An agent never answers another agent uncalled, and a line of an agent never calls one (#18, item 1).
  if (line.speaker.kind === "agent") return decided("silent", "agent_author");
  // Any line of a person answers the pending question, or moves past it.
  const moved: GateEffects = state.pendingQuestion === null ? {} : { pendingQuestion: null };
  // Captions misspell names: `callsByName` tolerates one letter off and missing accents (ADR-0117). A name said exactly
  // wins over one a letter off, so "Alice" calls Alice, not Alise.
  const exactlyAnother = input.participants.some(
    (name) => name !== line.speaker.name && callsByName(line.text, name, { exact: true }),
  );
  const calledExactly = callsByName(line.text, input.agent.name, { exact: true });
  if (calledExactly || (!exactlyAnother && callsByName(line.text, input.agent.name))) {
    // Founder's decision (2026-11-12), kept in the call: asked to be quiet, the agent keeps out for a while.
    if (asksToBeQuiet(line.text)) {
      return decided("silent", "asked_to_be_quiet", { ...moved, silencedUntil: now + PROFILES.call.quietForMs });
    }
    return decided("speak", "addressed", { ...moved, silencedUntil: null });
  }
  if (exactlyAnother || callsSomeoneElse(line, input)) return decided("silent", "addressed_to_someone_else", moved);
  if (silenced) return decided("silent", "silenced", moved);
  if (input.proactivity === "off") return decided("silent", "proactivity_off", moved);
  if (input.peopleInCall <= 1) return uncalled(input, "one_to_one", moved);
  if (isGreeting(line.text)) return uncalled(input, "greeting", moved);
  // A question to the group is the people's to answer first; the time rule, not a model, says it went unanswered.
  if (isQuestion(line.text)) {
    return decided("silent", "question_pending", { pendingQuestion: { seq: line.seq, askedAt: line.at } });
  }
  return decided("ask_judge", "open_line", moved);
}

/** An entry nobody called for: speech, or a raised hand when the meeting setting caps it there (ADR-0117). */
function uncalled(input: CallTurnInput, reason: CallTurnReason, effects: GateEffects) {
  if (input.proactivity === "raise_hand") return decided("raise_hand", reason, { ...effects, handRaised: true });
  return decided("speak", reason, effects);
}

function decided(
  action: CallTurnDecision["action"],
  reason: CallTurnReason,
  effects: CallTurnDecision["effects"] = {},
): Result<CallTurnDecision, RulesRefusal> {
  return ok({ action, reason, effects });
}
