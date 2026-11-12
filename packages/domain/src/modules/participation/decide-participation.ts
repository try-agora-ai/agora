import { ok, type Result } from "../../platform/result.ts";
import type { ProactivityClassifier, ProactivityReason } from "../../ports/proactivity-classifier.ts";
import {
  decideByRules,
  type GateEffects,
  type RuleReason,
  type RulesInput,
  type RulesRefusal,
} from "./decide-by-rules.ts";
import { THRESHOLDS } from "./profiles.ts";

// #1045: the participation gate, the same for a Room and for a call (epic #1043). Rules in code decide first; what they
// leave open goes to the classifier, which only proposes: its score becomes a raised hand or, rarer, speech by the
// thresholds below. A classifier that fails keeps the agent silent for that line and is not retried (fail closed).

export type ParticipationInput = RulesInput & {
  agent: { id: string; name: string; description: string };
  /** Items of the Room memory related to the conversation, as text, read with the requester's access. */
  record: string[];
  /** Names of the Collections the agent reads in this Room. */
  collections: string[];
};

/** What the caller must change in the agent's state: the rules' effects, and an uncalled entry when there is one. */
type ParticipationEffects = GateEffects & { handRaised?: boolean; entryAt?: number };

export type ParticipationDecision = {
  action: "silent" | "raise_hand" | "speak";
  reason: RuleReason | ProactivityReason | "below_threshold" | "classifier_failed";
  via: "rules" | "classifier";
  score?: number;
  model?: string;
  effects: ParticipationEffects;
};

/** How many of the last lines the classifier reads; older ones are the Room memory's job. */
const CLASSIFIER_LINES = 12;

export async function decideParticipation(
  classifier: ProactivityClassifier,
  input: ParticipationInput,
  options: { signal: AbortSignal },
): Promise<Result<ParticipationDecision, RulesRefusal>> {
  const rules = decideByRules(input);
  if (!rules.ok) return rules;
  const outcome = rules.value;
  if (outcome.kind === "final") {
    return ok({ action: outcome.action, reason: outcome.reason, via: "rules", effects: outcome.effects });
  }

  const lines = input.trigger.kind === "line" ? [...input.recent, input.trigger.line] : input.recent;
  let proposal: { reason: ProactivityReason; score: number };
  try {
    proposal = await classifier.propose(
      {
        profile: input.profile,
        agent: { name: input.agent.name, description: input.agent.description },
        lines: lines.slice(-CLASSIFIER_LINES).map((line) => ({ speaker: line.speaker.name, text: line.text })),
        record: input.record,
        collections: input.collections,
        hint: outcome.hint,
      },
      options,
    );
  } catch {
    // Fail closed and once: a retry would answer later than the conversation, when the moment has passed.
    return ok({ action: "silent", reason: "classifier_failed", via: "classifier", effects: outcome.effects });
  }

  const decided = { via: "classifier" as const, score: proposal.score, model: classifier.model };
  if (proposal.reason === "nothing_to_add") {
    return ok({ action: "silent", reason: "nothing_to_add", ...decided, effects: outcome.effects });
  }
  // The meeting setting "raise_hand" caps an uncalled entry at a raised hand, however sure the classifier is.
  if (proposal.score >= THRESHOLDS.speak && input.proactivity === "speak") {
    return ok({
      action: "speak",
      reason: proposal.reason,
      ...decided,
      effects: { ...outcome.effects, entryAt: input.now },
    });
  }
  if (proposal.score >= THRESHOLDS.raiseHand) {
    return ok({
      action: "raise_hand",
      reason: proposal.reason,
      ...decided,
      effects: { ...outcome.effects, handRaised: true, entryAt: input.now },
    });
  }
  return ok({ action: "silent", reason: "below_threshold", ...decided, effects: outcome.effects });
}
