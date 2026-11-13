import { expect, it } from "vitest";
import { decideByRules, type RulesInput, type RulesOutcome, type RulesRefusal } from "./decide-by-rules.ts";

type Case = { rule: string; overrides: Partial<RulesInput>; expected: RulesOutcome };
type Refusal = { rule: string; overrides: Partial<RulesInput>; code: RulesRefusal["code"] };

// #1045: whether an agent stays silent, raises its hand or speaks is decided by rules in code first; only what the
// rules leave open goes to the classifier. Times are literal milliseconds; "atlas" is the agent being decided for.

const MINUTE = 60_000;
const NOW = 1_000 * MINUTE;
const SCOPE = { workspaceId: "ws_a", roomId: "room_a" };

function line(seq: number, text: string, speaker: { kind: "person" | "agent"; name: string; id?: string }) {
  return { ...SCOPE, seq, at: NOW - (10 - seq) * 1_000, speaker, text };
}

const ANA = { kind: "person", name: "Ana", id: "user_ana" } as const;

function input(overrides: Partial<RulesInput> = {}): RulesInput {
  return {
    ...SCOPE,
    profile: "call",
    now: NOW,
    agent: { id: "agent_atlas", name: "Atlas" },
    trigger: { kind: "line", line: line(9, "Bom dia a todos", ANA) },
    recent: [],
    participants: [],
    state: { lastSpokeAt: null, entries: [], silencedUntil: null, handRaised: false, pendingQuestion: null },
    speechInProgress: false,
    proactivity: "speak",
    evidence: { recordItems: 1, collections: 0 },
    grounding: true,
    ...overrides,
  };
}

// fails if: being called by name does not make the agent speak
it("an agent called by name speaks", () => {
  const result = decideByRules(
    input({ trigger: { kind: "line", line: line(9, "Atlas, qual foi o valor que fechamos com a gráfica?", ANA) } }),
  );
  expect(result).toEqual({
    ok: true,
    value: { kind: "final", action: "speak", reason: "addressed", effects: { silencedUntil: null } },
  });
});

const SILENCED = {
  lastSpokeAt: null,
  entries: [],
  silencedUntil: NOW + MINUTE,
  handRaised: false,
  pendingQuestion: null,
};

// fails if: the precedence between being called, being asked to be quiet and an agent's own lines is broken
it.each<Case>([
  {
    rule: "being asked to be quiet in the same line that calls the agent wins, and silences it",
    overrides: { trigger: { kind: "line", line: line(9, "Atlas, fica quieto", ANA) } },
    expected: {
      kind: "final",
      action: "silent",
      reason: "asked_to_be_quiet",
      effects: { silencedUntil: NOW + 10 * MINUTE },
    },
  },
  {
    rule: "a line written by an agent never makes an agent speak, even calling it by name",
    overrides: {
      trigger: {
        kind: "line",
        line: line(9, "Atlas, o que acha?", { kind: "agent", name: "Scout", id: "agent_scout" }),
      },
    },
    expected: { kind: "final", action: "silent", reason: "agent_author", effects: {} },
  },
  {
    rule: "a silenced agent stays silent while it is not called",
    overrides: { state: SILENCED, trigger: { kind: "line", line: line(9, "o prazo é sexta?", ANA) } },
    expected: { kind: "final", action: "silent", reason: "silenced", effects: {} },
  },
  {
    rule: "a silenced agent called by name speaks again, and the silence ends",
    overrides: { state: SILENCED, trigger: { kind: "line", line: line(9, "Atlas, e agora, qual o prazo?", ANA) } },
    expected: { kind: "final", action: "speak", reason: "addressed", effects: { silencedUntil: null } },
  },
])("$rule", ({ overrides, expected }) => {
  expect(decideByRules(input(overrides))).toEqual({ ok: true, value: expected });
});

const QUIET_STATE = { lastSpokeAt: null, entries: [], silencedUntil: null, handRaised: false, pendingQuestion: null };
const STATEMENT = { kind: "line", line: line(9, "o fornecedor vai entregar na terça", ANA) } as const;

// fails if: an uncalled entry gets past a barrier it should stop at, or is stopped with none in the way.
// Call profile: 90 s after speaking, at most 4 entries in 30 min. Room profile: 10 min, at most 3 in 1 h.
it.each<Case>([
  {
    rule: "an agent never talks over a person who is speaking",
    overrides: { speechInProgress: true },
    expected: { kind: "final", action: "silent", reason: "someone_speaking", effects: {} },
  },
  {
    rule: "a line that calls someone present is theirs to answer",
    overrides: {
      participants: ["Ana", "Bruno"],
      trigger: { kind: "line", line: line(9, "Bruno, você fecha o orçamento?", ANA) },
    },
    expected: { kind: "final", action: "silent", reason: "addressed_to_someone_else", effects: {} },
  },
  {
    rule: "in a call, an agent that spoke 89 s ago waits",
    overrides: { state: { ...QUIET_STATE, lastSpokeAt: NOW - 89_000 } },
    expected: { kind: "final", action: "silent", reason: "cooldown", effects: {} },
  },
  {
    rule: "in a call, an agent that spoke 90 s ago may enter",
    overrides: { state: { ...QUIET_STATE, lastSpokeAt: NOW - 90_000 } },
    expected: { kind: "ask_classifier", hint: null, effects: {} },
  },
  {
    rule: "in a Room, an agent that spoke 9 min ago waits",
    overrides: { profile: "room", state: { ...QUIET_STATE, lastSpokeAt: NOW - 9 * MINUTE } },
    expected: { kind: "final", action: "silent", reason: "cooldown", effects: {} },
  },
  {
    rule: "in a call, a 5th entry within 30 min is refused",
    overrides: {
      state: { ...QUIET_STATE, entries: [NOW - 29 * MINUTE, NOW - 20 * MINUTE, NOW - 10 * MINUTE, NOW - 2 * MINUTE] },
    },
    expected: { kind: "final", action: "silent", reason: "cap_reached", effects: {} },
  },
  {
    rule: "in a call, entries older than 30 min do not count",
    overrides: {
      state: { ...QUIET_STATE, entries: [NOW - 31 * MINUTE, NOW - 20 * MINUTE, NOW - 10 * MINUTE, NOW - 2 * MINUTE] },
    },
    expected: { kind: "ask_classifier", hint: null, effects: {} },
  },
  {
    rule: "in a Room, a 4th entry within 1 h is refused",
    overrides: {
      profile: "room",
      state: { ...QUIET_STATE, entries: [NOW - 59 * MINUTE, NOW - 40 * MINUTE, NOW - 20 * MINUTE] },
    },
    expected: { kind: "final", action: "silent", reason: "cap_reached", effects: {} },
  },
  {
    rule: "an agent with its hand up does not raise it again",
    overrides: { state: { ...QUIET_STATE, handRaised: true } },
    expected: { kind: "final", action: "silent", reason: "hand_already_raised", effects: {} },
  },
  {
    rule: "without a related memory item nor a Collection, the agent does not enter on its own",
    overrides: { evidence: { recordItems: 0, collections: 0 } },
    expected: { kind: "final", action: "silent", reason: "no_evidence", effects: {} },
  },
  {
    rule: "with grounding off, the classifier is asked even without evidence",
    overrides: { evidence: { recordItems: 0, collections: 0 }, grounding: false },
    expected: { kind: "ask_classifier", hint: null, effects: {} },
  },
  {
    rule: "a Collection the agent reads is evidence enough",
    overrides: { evidence: { recordItems: 0, collections: 2 } },
    expected: { kind: "ask_classifier", hint: null, effects: {} },
  },
])("$rule", ({ overrides, expected }) => {
  expect(decideByRules(input({ trigger: STATEMENT, ...overrides }))).toEqual({
    ok: true,
    value: expected,
  });
});

const BRUNO = { kind: "person", name: "Bruno", id: "user_bruno" } as const;
const PENDING = { ...QUIET_STATE, pendingQuestion: { seq: 7, askedAt: NOW - 10_000 } };

// fails if: the time rule of an unanswered question waits the wrong time, never cancels, or lets the model decide it
it.each<Case>([
  {
    rule: "a question to no one in particular is watched, not answered at once",
    overrides: { trigger: { kind: "line", line: line(9, "qual foi o valor que fechamos com a gráfica?", ANA) } },
    expected: {
      kind: "final",
      action: "silent",
      reason: "question_pending",
      effects: { pendingQuestion: { seq: 9, askedAt: NOW - 1_000 } },
    },
  },
  {
    rule: "a question without a question mark, as captions often write it, is watched too",
    overrides: { trigger: { kind: "line", line: line(9, "quando é a entrega do material", ANA) } },
    expected: {
      kind: "final",
      action: "silent",
      reason: "question_pending",
      effects: { pendingQuestion: { seq: 9, askedAt: NOW - 1_000 } },
    },
  },
  {
    rule: "someone else speaking after the question answers it, and the watch ends",
    overrides: { state: PENDING, trigger: { kind: "line", line: line(9, "foi doze mil, se não me engano", BRUNO) } },
    expected: { kind: "ask_classifier", hint: null, effects: { pendingQuestion: null } },
  },
  {
    rule: "in a call, a question unanswered for 10 s goes to the classifier as unanswered",
    overrides: { state: PENDING, trigger: { kind: "tick" } },
    expected: { kind: "ask_classifier", hint: "unanswered_question", effects: { pendingQuestion: null } },
  },
  {
    rule: "in a call, a question unanswered for 9 s is still waited for",
    overrides: { state: { ...PENDING, pendingQuestion: { seq: 7, askedAt: NOW - 9_000 } }, trigger: { kind: "tick" } },
    expected: { kind: "final", action: "silent", reason: "question_pending", effects: {} },
  },
  {
    rule: "in a Room, a question waits 5 min",
    overrides: { profile: "room", state: PENDING, trigger: { kind: "tick" } },
    expected: { kind: "final", action: "silent", reason: "question_pending", effects: {} },
  },
  {
    rule: "a tick with no question pending does nothing",
    overrides: { trigger: { kind: "tick" } },
    expected: { kind: "final", action: "silent", reason: "nothing_pending", effects: {} },
  },
  {
    rule: "a due question meeting a barrier is dropped, not asked again on every tick",
    overrides: { state: { ...PENDING, lastSpokeAt: NOW - 30_000 }, trigger: { kind: "tick" } },
    expected: { kind: "final", action: "silent", reason: "cooldown", effects: { pendingQuestion: null } },
  },
])("$rule", ({ overrides, expected }) => {
  expect(decideByRules(input(overrides))).toEqual({ ok: true, value: expected });
});

// fails if: a snapshot mixing workspaces or Rooms, or holding a line after the decision's time, is decided anyway
it.each<Refusal>([
  {
    rule: "a recent line of another workspace",
    overrides: { recent: [{ ...line(3, "segredo", ANA), workspaceId: "ws_b" }] },
    code: "mixed_scope",
  },
  {
    rule: "a trigger line of another Room",
    overrides: { trigger: { kind: "line", line: { ...line(9, "Atlas, qual o prazo?", ANA), roomId: "room_b" } } },
    code: "mixed_scope",
  },
  {
    rule: "a line said after the decision's time",
    overrides: { trigger: { kind: "line", line: { ...line(9, "Atlas, qual o prazo?", ANA), at: NOW + 1 } } },
    code: "future_line",
  },
  {
    rule: "a recent line that comes after the trigger",
    overrides: {
      recent: [line(9, "depois", ANA)],
      trigger: { kind: "line", line: line(8, "Atlas, qual o prazo?", ANA) },
    },
    code: "future_line",
  },
])("refuses $rule", ({ overrides, code }) => {
  expect(decideByRules(input(overrides))).toEqual({ ok: false, error: { code } });
});

// fails if: the silence of "be quiet" never ends, ends early, or a meeting setting that turns proactivity off still
// lets the agent enter uncalled. Founder's decision (2026-11-12): quiet for a while, then back; called, it answers.
it.each<Case>([
  {
    rule: "in a call, the silence ends 10 min after it was asked, and the agent may enter on its own again",
    overrides: { trigger: STATEMENT, state: { ...QUIET_STATE, silencedUntil: NOW } },
    expected: { kind: "ask_classifier", hint: null, effects: {} },
  },
  {
    rule: "in a call, one millisecond before the silence ends, the agent is still silent",
    overrides: { trigger: STATEMENT, state: { ...QUIET_STATE, silencedUntil: NOW + 1 } },
    expected: { kind: "final", action: "silent", reason: "silenced", effects: {} },
  },
  {
    rule: "in a Room, being asked to be quiet silences the agent for 1 h",
    overrides: { profile: "room", trigger: { kind: "line", line: line(9, "Atlas, be quiet", ANA) } },
    expected: {
      kind: "final",
      action: "silent",
      reason: "asked_to_be_quiet",
      effects: { silencedUntil: NOW + 60 * MINUTE },
    },
  },
  {
    rule: "with proactivity off, the agent never enters on its own",
    overrides: { trigger: STATEMENT, proactivity: "off" },
    expected: { kind: "final", action: "silent", reason: "proactivity_off", effects: {} },
  },
  {
    rule: "with proactivity off, the agent called by name still speaks",
    overrides: { proactivity: "off", trigger: { kind: "line", line: line(9, "Atlas, qual o prazo?", ANA) } },
    expected: { kind: "final", action: "speak", reason: "addressed", effects: { silencedUntil: null } },
  },
])("$rule", ({ overrides, expected }) => {
  expect(decideByRules(input(overrides))).toEqual({ ok: true, value: expected });
});
