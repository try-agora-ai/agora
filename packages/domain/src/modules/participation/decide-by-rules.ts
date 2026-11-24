import { err, ok, type Result } from "../../platform/result.ts";
import { asksToBeQuiet, callsByName, isQuestion } from "./addressing.ts";
import { PROFILES } from "./profiles.ts";

// #1045: the first step of the participation gate. Rules in code decide everything they can (called by name, asked to
// be quiet, someone speaking, cooldown, cap, no evidence) before any model; only what they leave open goes to the
// classifier. A pure function over a snapshot the caller already authorized: no database, no clock, no text in logs.

export type Profile = "room" | "call";

type Speaker = { kind: "person" | "agent"; name: string; id?: string };

/** A message of a Room or an utterance of a call, with the scope it was read from. */
type Line = { workspaceId: string; roomId: string; seq: number; at: number; speaker: Speaker; text: string };

export type AgentGateState = {
  /** When the agent last spoke in this Room or call, called or not. */
  lastSpokeAt: number | null;
  /** When the agent entered on its own (raised its hand or spoke uncalled), within the profile's cap window or older. */
  entries: number[];
  /** Asked to be quiet: silent on its own until then, or until called by name. */
  silencedUntil: number | null;
  /** The agent's hand is up and not yet answered. */
  handRaised: boolean;
  /** A person's question no one answered yet, by seq and when it was asked. */
  pendingQuestion: { seq: number; askedAt: number } | null;
};

export type RulesInput = {
  workspaceId: string;
  roomId: string;
  profile: Profile;
  now: number;
  agent: { id: string; name: string };
  /** A new line, or a tick of time with no new line (to see whether a question went unanswered). */
  trigger: { kind: "line"; line: Line } | { kind: "tick" };
  /** The lines before the trigger, oldest first. */
  recent: Line[];
  /** The names of the people present, to tell a line addressed to one of them. */
  participants: string[];
  state: AgentGateState;
  /** Someone is speaking right now (a call); an agent never talks over a person. */
  speechInProgress: boolean;
  /**
   * How the agent behaves when nobody called it (its meeting setting): speak when sure, only raise a hand, or never
   * enter on its own. Called by name, it always answers.
   */
  proactivity: "speak" | "raise_hand" | "off";
  /** What could ground an uncalled entry: related items of the Room memory and Collections the agent reads. */
  evidence: { recordItems: number; collections: number };
  /** Without evidence the agent does not enter on its own (founder's decision, 2026-11-12). */
  grounding: boolean;
};

export type RuleReason =
  | "addressed"
  | "asked_to_be_quiet"
  | "agent_author"
  | "silenced"
  | "proactivity_off"
  | "someone_speaking"
  | "addressed_to_someone_else"
  | "cooldown"
  | "cap_reached"
  | "hand_already_raised"
  | "no_evidence"
  | "question_pending"
  | "nothing_pending";

/** What the caller must change in the agent's state, whatever the action. */
export type GateEffects = {
  silencedUntil?: number | null;
  pendingQuestion?: { seq: number; askedAt: number } | null;
};

export type RulesOutcome =
  | { kind: "final"; action: "silent" | "speak"; reason: RuleReason; effects: GateEffects }
  | { kind: "ask_classifier"; hint: "unanswered_question" | null; effects: GateEffects };

export type RulesRefusal = { code: "mixed_scope" } | { code: "future_line" };

export function decideByRules(input: RulesInput): Result<RulesOutcome, RulesRefusal> {
  const refusal = refuseSnapshot(input);
  if (refusal !== null) return err(refusal);
  const { trigger, state, now } = input;
  const limits = PROFILES[input.profile];
  // Founder's decision (2026-11-12): asked to be quiet, the agent keeps out for a while, then may enter again.
  const silenced = state.silencedUntil !== null && now < state.silencedUntil;
  let hint: "unanswered_question" | null = null;
  let effects: GateEffects = {};

  if (trigger.kind === "line") {
    const { line } = trigger;
    // An agent never answers another agent uncalled, and a line of an agent never calls one (#18, item 1).
    if (line.speaker.kind === "agent") return final("silent", "agent_author");
    if (callsByName(line.text, input.agent.name)) {
      // Asking to be quiet wins over being called in the same line; being called otherwise ends the silence.
      if (asksToBeQuiet(line.text)) {
        return final("silent", "asked_to_be_quiet", { silencedUntil: now + limits.quietForMs });
      }
      return final("speak", "addressed", { silencedUntil: null });
    }
    if (silenced) return final("silent", "silenced");
    if (input.proactivity === "off") return final("silent", "proactivity_off");
    if (callsSomeoneElse(line, input)) return final("silent", "addressed_to_someone_else");
    // A question to no one in particular is the people's to answer first: the agent only watches it, and the time
    // rule below, not the model, says when it went unanswered (the lab of #526: models misjudge elapsed time).
    if (isQuestion(line.text)) {
      return final("silent", "question_pending", { pendingQuestion: { seq: line.seq, askedAt: line.at } });
    }
    // Any other line of a person answers the pending question, or moves past it.
    if (state.pendingQuestion !== null) effects = { pendingQuestion: null };
  } else {
    if (silenced) return final("silent", "silenced");
    if (input.proactivity === "off") return final("silent", "proactivity_off");
    if (state.pendingQuestion === null) return final("silent", "nothing_pending");
    if (now - state.pendingQuestion.askedAt < limits.questionWaitMs) return final("silent", "question_pending");
    // A due question gets one chance: whatever the barriers below say, it is not taken up again on the next tick.
    hint = "unanswered_question";
    effects = { pendingQuestion: null };
  }

  if (input.speechInProgress) return final("silent", "someone_speaking", effects);
  if (state.lastSpokeAt !== null && now - state.lastSpokeAt < limits.cooldownMs) {
    return final("silent", "cooldown", effects);
  }
  const recentEntries = state.entries.filter((at) => now - at < limits.cap.windowMs);
  if (recentEntries.length >= limits.cap.count) return final("silent", "cap_reached", effects);
  if (state.handRaised) return final("silent", "hand_already_raised", effects);
  if (input.grounding && input.evidence.recordItems === 0 && input.evidence.collections === 0) {
    return final("silent", "no_evidence", effects);
  }
  return ok({ kind: "ask_classifier", hint, effects });
}

/**
 * The snapshot must be of one Room of one workspace, and nothing in it may come after the decision: the caller read it
 * with the requester's access, and a mixed or future line would let the decision see what that access did not.
 */
export function refuseSnapshot(
  input: Pick<RulesInput, "workspaceId" | "roomId" | "now" | "trigger" | "recent">,
): RulesRefusal | null {
  const lines = input.trigger.kind === "line" ? [...input.recent, input.trigger.line] : input.recent;
  if (lines.some((line) => line.workspaceId !== input.workspaceId || line.roomId !== input.roomId)) {
    return { code: "mixed_scope" };
  }
  if (lines.some((line) => line.at > input.now)) return { code: "future_line" };
  if (input.trigger.kind === "line") {
    const { seq } = input.trigger.line;
    if (input.recent.some((line) => line.seq >= seq)) return { code: "future_line" };
  }
  return null;
}

/** Whether the line calls someone present (a person, or in a call another agent) other than its speaker. */
export function callsSomeoneElse(line: Line, input: Pick<RulesInput, "participants">): boolean {
  return input.participants.some((name) => name !== line.speaker.name && callsByName(line.text, name));
}

function final(
  action: "silent" | "speak",
  reason: RuleReason,
  effects: GateEffects = {},
): { ok: true; value: RulesOutcome } {
  return ok({ kind: "final", action, reason, effects });
}
