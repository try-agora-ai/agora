import { expect, it } from "vitest";
import { ProactivityClassifierError } from "../../ports/proactivity-classifier.ts";
import { FakeProactivityClassifier } from "../../testing/fakes/proactivity-classifier.ts";
import { decideParticipation, type ParticipationInput } from "./decide-participation.ts";

// #1045: the cascade. Rules first; what they leave open goes to the classifier, whose proposal becomes a raised hand at
// a score of 0.80 or more and speech only at 0.95 or more. A classifier that fails keeps the agent silent, once.

const NOW = 60_000_000;
const SCOPE = { workspaceId: "ws_a", roomId: "room_a" };
const ANA = { kind: "person", name: "Ana", id: "user_ana" } as const;

function line(seq: number, text: string) {
  return { ...SCOPE, seq, at: NOW - (10 - seq) * 1_000, speaker: ANA, text };
}

function input(text: string, overrides: Partial<ParticipationInput> = {}): ParticipationInput {
  return {
    ...SCOPE,
    profile: "call",
    now: NOW,
    agent: { id: "agent_atlas", name: "Atlas", description: "Keeps the print shop's deals." },
    trigger: { kind: "line", line: line(9, text) },
    recent: [line(8, "vamos fechar com a gráfica nova")],
    participants: ["Ana"],
    state: { lastSpokeAt: null, entries: [], silencedUntil: null, handRaised: false, pendingQuestion: null },
    speechInProgress: false,
    proactivity: "speak",
    evidence: { recordItems: 1, collections: 0 },
    grounding: true,
    record: ["Decided on 2026-11-03: the print shop deal is R$ 12.000."],
    collections: [],
    ...overrides,
  };
}

const STATEMENT = "o valor com a gráfica ficou em quinze mil";

// fails if: a rule's decision reaches the model, or the model is skipped when the rules leave the decision open
it("a decision the rules take never calls the classifier", async () => {
  const classifier = new FakeProactivityClassifier();
  const decision = await decideParticipation(classifier, input("Atlas, qual o prazo?"), {
    signal: new AbortController().signal,
  });
  expect(decision).toEqual({
    ok: true,
    value: { action: "speak", reason: "addressed", via: "rules", effects: { silencedUntil: null } },
  });
  expect(classifier.calls).toEqual([]);
});

// fails if: the thresholds that turn a proposal into an action are wrong at their edges
it.each([
  { score: 0.79, action: "silent", reason: "below_threshold", effects: {} },
  { score: 0.8, action: "raise_hand", reason: "contradicts_record", effects: { handRaised: true, entryAt: NOW } },
  { score: 0.94, action: "raise_hand", reason: "contradicts_record", effects: { handRaised: true, entryAt: NOW } },
  { score: 0.95, action: "speak", reason: "contradicts_record", effects: { entryAt: NOW } },
] as const)("a proposal scored $score becomes $action", async ({ score, action, reason, effects }) => {
  const classifier = new FakeProactivityClassifier().willPropose({ reason: "contradicts_record", score });
  const decision = await decideParticipation(classifier, input(STATEMENT), { signal: new AbortController().signal });
  expect(decision).toEqual({
    ok: true,
    value: { action, reason, via: "classifier", score, model: "fake-proactivity", effects },
  });
});

// fails if: a proposal to stay silent is taken as a reason to enter
it("a proposal of nothing to add keeps the agent silent, whatever its score", async () => {
  const classifier = new FakeProactivityClassifier().willPropose({ reason: "nothing_to_add", score: 0.99 });
  const decision = await decideParticipation(classifier, input(STATEMENT), { signal: new AbortController().signal });
  expect(decision).toEqual({
    ok: true,
    value: {
      action: "silent",
      reason: "nothing_to_add",
      via: "classifier",
      score: 0.99,
      model: "fake-proactivity",
      effects: {},
    },
  });
});

// fails if: a failing classifier lets the agent enter, or is called again
it("a failing classifier keeps the agent silent and is not retried", async () => {
  const classifier = new FakeProactivityClassifier().willFail(new ProactivityClassifierError("status 500"));
  const decision = await decideParticipation(classifier, input(STATEMENT), { signal: new AbortController().signal });
  expect(decision).toEqual({
    ok: true,
    value: { action: "silent", reason: "classifier_failed", via: "classifier", effects: {} },
  });
  expect(classifier.calls.length).toBe(1);
});

// fails if: the classifier reads anything beyond the last lines, the memory items and the agent's description
it("the classifier reads the last lines, the related memory and the hint", async () => {
  const classifier = new FakeProactivityClassifier().willPropose({ reason: "nothing_to_add", score: 0 });
  await decideParticipation(classifier, input(STATEMENT), { signal: new AbortController().signal });
  expect(classifier.calls).toEqual([
    {
      profile: "call",
      agent: { name: "Atlas", description: "Keeps the print shop's deals." },
      lines: [
        { speaker: "Ana", text: "vamos fechar com a gráfica nova" },
        { speaker: "Ana", text: "o valor com a gráfica ficou em quinze mil" },
      ],
      record: ["Decided on 2026-11-03: the print shop deal is R$ 12.000."],
      collections: [],
      hint: null,
    },
  ]);
});

// fails if: the effects the rules asked for are lost when the classifier decides
it("the rules' effects survive the classifier's decision", async () => {
  const classifier = new FakeProactivityClassifier().willPropose({ reason: "unanswered_question", score: 0.85 });
  const decision = await decideParticipation(
    classifier,
    input(STATEMENT, {
      trigger: { kind: "tick" },
      state: {
        lastSpokeAt: null,
        entries: [],
        silencedUntil: null,
        handRaised: false,
        pendingQuestion: { seq: 8, askedAt: NOW - 10_000 },
      },
    }),
    { signal: new AbortController().signal },
  );
  expect(decision).toEqual({
    ok: true,
    value: {
      action: "raise_hand",
      reason: "unanswered_question",
      via: "classifier",
      score: 0.85,
      model: "fake-proactivity",
      effects: { pendingQuestion: null, handRaised: true, entryAt: NOW },
    },
  });
});

// fails if: the meeting setting "raise hand only" lets a sure classifier speak uncalled
it("with proactivity set to raise a hand, even a proposal scored 0.99 only raises the hand", async () => {
  const classifier = new FakeProactivityClassifier().willPropose({ reason: "contradicts_record", score: 0.99 });
  const decision = await decideParticipation(classifier, input(STATEMENT, { proactivity: "raise_hand" }), {
    signal: new AbortController().signal,
  });
  expect(decision).toEqual({
    ok: true,
    value: {
      action: "raise_hand",
      reason: "contradicts_record",
      via: "classifier",
      score: 0.99,
      model: "fake-proactivity",
      effects: { handRaised: true, entryAt: NOW },
    },
  });
});
