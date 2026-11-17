import { expect, it } from "vitest";
import { applyGateEffects, EMPTY_GATE_STATE } from "./gate-state.ts";

// fails if: the state between lines loses the silence, the question, the raised hand, an entry or the agent's speech
it("the state follows the gate's effects, and speaking lowers the hand", () => {
  const raised = { ...EMPTY_GATE_STATE, handRaised: true };
  expect(
    applyGateEffects(
      raised,
      { action: "silent", effects: { silencedUntil: 99, pendingQuestion: { seq: 3, askedAt: 5 } } },
      10,
    ),
  ).toEqual({ ...raised, silencedUntil: 99, pendingQuestion: { seq: 3, askedAt: 5 } });
  expect(applyGateEffects(raised, { action: "speak", effects: { entryAt: 20 } }, 20)).toEqual({
    ...raised,
    lastSpokeAt: 20,
    handRaised: false,
    entries: [20],
  });
});

// fails if: entries pile up forever in a long call
it("drops entries older than a day", () => {
  const old = { ...EMPTY_GATE_STATE, entries: [0, 86_400_001] };
  expect(applyGateEffects(old, { action: "silent", effects: {} }, 86_400_002).entries).toEqual([86_400_001]);
});
