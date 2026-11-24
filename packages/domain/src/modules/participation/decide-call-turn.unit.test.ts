import { expect, it } from "vitest";
import { type CallTurnDecision, type CallTurnInput, decideCallTurn } from "./decide-call-turn.ts";

type Case = { rule: string; overrides: Partial<CallTurnInput>; expected: CallTurnDecision };

// #1307: in a call, an agent answers as in a natural conversation (founder's decision, 2026-11-23). Alone with one
// person it answers every line; with two or more people it answers when called by name, a greeting to everyone, or a
// question to the group nobody answered in time. Any other line goes to the judge of the call (a model, not the chat's classifier). "atlas" is the agent decided
// for; "Nova" is another agent in the call. Times are literal milliseconds.

const NOW = 1_000_000;
const SCOPE = { workspaceId: "ws_a", roomId: "room_a" };
const ANA = { kind: "person", name: "Ana" } as const;
const BRUNO = { kind: "person", name: "Bruno" } as const;
const NOVA = { kind: "agent", name: "Nova", id: "agent_nova" } as const;
const QUIET_STATE = { lastSpokeAt: null, entries: [], silencedUntil: null, handRaised: false, pendingQuestion: null };

function line(seq: number, text: string, speaker: { kind: "person" | "agent"; name: string; id?: string } = ANA) {
  return { ...SCOPE, seq, at: NOW - (10 - seq) * 100, speaker, text };
}

function said(text: string, speaker?: { kind: "person" | "agent"; name: string; id?: string }) {
  return { trigger: { kind: "line", line: line(9, text, speaker) } } as const;
}

function input(overrides: Partial<CallTurnInput> = {}): CallTurnInput {
  return {
    ...SCOPE,
    now: NOW,
    agent: { id: "agent_atlas", name: "Atlas" },
    trigger: { kind: "line", line: line(9, "I think the launch slipped a week") },
    recent: [],
    participants: ["Ana", "Bruno", "Nova"],
    peopleInCall: 1,
    state: QUIET_STATE,
    proactivity: "speak",
    questionWaitMs: 2_000,
    ...overrides,
  };
}

// fails if: alone with one person, a line of hers goes unanswered (the call of 2026-11-23: nobody answered)
it.each<Case>([
  {
    rule: "a greeting",
    overrides: said("Hi there"),
    expected: { action: "speak", reason: "one_to_one", effects: {} },
  },
  {
    rule: "a question to anyone, answered at once: nobody else could answer it",
    overrides: said("is anyone hearing me?"),
    expected: { action: "speak", reason: "one_to_one", effects: {} },
  },
  {
    rule: "a statement",
    overrides: said("I think the launch slipped a week"),
    expected: { action: "speak", reason: "one_to_one", effects: {} },
  },
  {
    rule: "a line naming someone who is not in the call",
    overrides: { ...said("Carla would know"), participants: ["Ana", "Nova"] },
    expected: { action: "speak", reason: "one_to_one", effects: {} },
  },
  {
    rule: "a statement after a question the agent was still watching, which it no longer waits for",
    overrides: { ...said("never mind"), state: { ...QUIET_STATE, pendingQuestion: { seq: 8, askedAt: NOW - 500 } } },
    expected: { action: "speak", reason: "one_to_one", effects: { pendingQuestion: null } },
  },
])("one person in the call: $rule gets an answer", ({ overrides, expected }) => {
  expect(decideCallTurn(input(overrides))).toEqual({ ok: true, value: expected });
});

// fails if: with two or more people the rules miss what is plainly addressed to the agent or to all, or decide alone a
// line only the judge can tell (talk between people or to the agents)
it.each<Case>([
  {
    rule: "called by name, it answers",
    overrides: said("Atlas, what did we decide on pricing?"),
    expected: { action: "speak", reason: "addressed", effects: { silencedUntil: null } },
  },
  {
    rule: "a greeting to everyone gets an answer",
    overrides: said("Good morning everyone"),
    expected: { action: "speak", reason: "greeting", effects: {} },
  },
  {
    rule: "a greeting in Portuguese gets an answer",
    overrides: said("Bom dia, pessoal"),
    expected: { action: "speak", reason: "greeting", effects: {} },
  },
  {
    rule: "a question to the group is watched first: the people may answer it",
    overrides: said("Does anyone know when the contract renews?"),
    expected: {
      action: "silent",
      reason: "question_pending",
      effects: { pendingQuestion: { seq: 9, askedAt: NOW - 100 } },
    },
  },
  {
    rule: "a person answering the question takes it off the agent; whether the line is to the agents is the judge's",
    overrides: {
      ...said("It renews in March", BRUNO),
      state: { ...QUIET_STATE, pendingQuestion: { seq: 8, askedAt: NOW - 1_000 } },
    },
    expected: { action: "ask_judge", reason: "open_line", effects: { pendingQuestion: null } },
  },
  {
    rule: "any other line is the judge's: talk between people, or to the agents without a name",
    overrides: said("I think the launch slipped a week", BRUNO),
    expected: { action: "ask_judge", reason: "open_line", effects: {} },
  },
  {
    rule: "a line to another person present is theirs",
    overrides: said("Bruno, can you share your screen?"),
    expected: { action: "silent", reason: "addressed_to_someone_else", effects: {} },
  },
  {
    rule: "a person answering the question to another person takes it off the agent",
    overrides: {
      ...said("Bruno, yes, Friday."),
      state: { ...QUIET_STATE, pendingQuestion: { seq: 8, askedAt: NOW - 1_000 } },
    },
    expected: { action: "silent", reason: "addressed_to_someone_else", effects: { pendingQuestion: null } },
  },
])("two people in the call: $rule", ({ overrides, expected }) => {
  expect(decideCallTurn(input({ peopleInCall: 2, ...overrides }))).toEqual({ ok: true, value: expected });
});

// fails if: a question nobody answered in the configured wait is not taken up, or is taken up before it
it.each<Case>([
  {
    rule: "before the wait, it keeps waiting",
    overrides: { state: { ...QUIET_STATE, pendingQuestion: { seq: 8, askedAt: NOW - 1_999 } } },
    expected: { action: "silent", reason: "question_pending", effects: {} },
  },
  {
    rule: "once the wait passed, a question plainly to the group is answered by rule, once",
    overrides: {
      recent: [line(8, "Does anyone know when the contract renews?")],
      state: { ...QUIET_STATE, pendingQuestion: { seq: 8, askedAt: NOW - 2_000 } },
    },
    expected: { action: "speak", reason: "unanswered_question", effects: { pendingQuestion: null } },
  },
  {
    rule: "once the wait passed, a question in Portuguese plainly to the group is answered by rule",
    overrides: {
      recent: [line(8, "Alguém sabe quando o contrato renova?")],
      state: { ...QUIET_STATE, pendingQuestion: { seq: 8, askedAt: NOW - 2_000 } },
    },
    expected: { action: "speak", reason: "unanswered_question", effects: { pendingQuestion: null } },
  },
  {
    rule: "once the wait passed, a question asking 'you' that merely mentions 'anyone' is the judge's",
    overrides: {
      recent: [line(8, "Did you tell anyone about the invoice?")],
      state: { ...QUIET_STATE, pendingQuestion: { seq: 8, askedAt: NOW - 2_000 } },
    },
    expected: { action: "ask_judge", reason: "unanswered_question", effects: { pendingQuestion: null } },
  },
  {
    rule: "once the wait passed, a question asking 'you' with 'anyone' as its last word is the judge's",
    overrides: {
      recent: [line(8, "Did you tell anyone?")],
      state: { ...QUIET_STATE, pendingQuestion: { seq: 8, askedAt: NOW - 2_000 } },
    },
    expected: { action: "ask_judge", reason: "unanswered_question", effects: { pendingQuestion: null } },
  },
  {
    rule: "once the wait passed, a question asking 'you' to help 'someone' is the judge's",
    overrides: {
      recent: [line(8, "Can you help someone?")],
      state: { ...QUIET_STATE, pendingQuestion: { seq: 8, askedAt: NOW - 2_000 } },
    },
    expected: { action: "ask_judge", reason: "unanswered_question", effects: { pendingQuestion: null } },
  },
  {
    rule: "once the wait passed, a question that calls on the group at its end is answered by rule",
    overrides: {
      recent: [line(8, "When does the contract renew, guys?")],
      state: { ...QUIET_STATE, pendingQuestion: { seq: 8, askedAt: NOW - 2_000 } },
    },
    expected: { action: "speak", reason: "unanswered_question", effects: { pendingQuestion: null } },
  },
  {
    rule: "once the wait passed, a question whose 'you' may be the other person is the judge's, once",
    overrides: {
      recent: [line(8, "Did you send the invoice?")],
      state: { ...QUIET_STATE, pendingQuestion: { seq: 8, askedAt: NOW - 2_000 } },
    },
    expected: { action: "ask_judge", reason: "unanswered_question", effects: { pendingQuestion: null } },
  },
  {
    rule: "the wait is the configured one",
    overrides: { questionWaitMs: 5_000, state: { ...QUIET_STATE, pendingQuestion: { seq: 8, askedAt: NOW - 2_000 } } },
    expected: { action: "silent", reason: "question_pending", effects: {} },
  },
  {
    rule: "with no question waiting, a tick is nothing",
    overrides: {},
    expected: { action: "silent", reason: "nothing_pending", effects: {} },
  },
])("two people, a tick of time: $rule", ({ overrides, expected }) => {
  expect(decideCallTurn(input({ peopleInCall: 2, trigger: { kind: "tick" }, ...overrides }))).toEqual({
    ok: true,
    value: expected,
  });
});

// fails if: another agent's line sets this one off, a line to the other agent is answered by this one, or the
// person's control over the agent (be quiet, the meeting setting) is lost in the natural conversation
it.each<Case>([
  {
    rule: "an agent's line never sets an agent off",
    overrides: said("Atlas, your turn", NOVA),
    expected: { action: "silent", reason: "agent_author", effects: {} },
  },
  {
    rule: "a line calling the other agent is the other agent's, even alone with one person",
    overrides: said("Nova, are you there?"),
    expected: { action: "silent", reason: "addressed_to_someone_else", effects: {} },
  },
  {
    rule: "a caption close to its name is the other agent's when it says the other agent's name exactly",
    overrides: {
      ...said("Alice, could you help?"),
      agent: { id: "agent_alise", name: "Alise" },
      participants: ["Alice"],
    },
    expected: { action: "silent", reason: "addressed_to_someone_else", effects: {} },
  },
  {
    rule: "a caption one letter off its name still calls it",
    overrides: { ...said("Atlass, could you help?"), participants: ["Ana"] },
    expected: { action: "speak", reason: "addressed", effects: { silencedUntil: null } },
  },
  {
    rule: "asked to be quiet, it keeps out for 10 minutes",
    overrides: said("Atlas, be quiet"),
    expected: { action: "silent", reason: "asked_to_be_quiet", effects: { silencedUntil: NOW + 600_000 } },
  },
  {
    rule: "while silenced, it does not answer uncalled",
    overrides: { ...said("Hi there"), state: { ...QUIET_STATE, silencedUntil: NOW + 1 } },
    expected: { action: "silent", reason: "silenced", effects: {} },
  },
  {
    rule: "while silenced, called by name, it answers",
    overrides: { ...said("Atlas, are you there?"), state: { ...QUIET_STATE, silencedUntil: NOW + 1 } },
    expected: { action: "speak", reason: "addressed", effects: { silencedUntil: null } },
  },
  {
    rule: "with the meeting setting off, it answers only when called",
    overrides: { ...said("Hi there"), proactivity: "off" },
    expected: { action: "silent", reason: "proactivity_off", effects: {} },
  },
  {
    rule: "with the meeting setting at raised hand, uncalled it only raises its hand",
    overrides: { ...said("Hi there"), proactivity: "raise_hand" },
    expected: { action: "raise_hand", reason: "one_to_one", effects: { handRaised: true } },
  },
])("in any call: $rule", ({ overrides, expected }) => {
  expect(decideCallTurn(input(overrides))).toEqual({ ok: true, value: expected });
});

// fails if: a snapshot of another Room, or with a line after the decision, is decided on
it("refuses a snapshot mixing Rooms or with a line after the decision", () => {
  expect(decideCallTurn(input({ recent: [{ ...line(3, "hi"), roomId: "room_b" }] }))).toEqual({
    ok: false,
    error: { code: "mixed_scope" },
  });
  expect(decideCallTurn(input({ recent: [{ ...line(3, "hi"), at: NOW + 1 }] }))).toEqual({
    ok: false,
    error: { code: "future_line" },
  });
});
