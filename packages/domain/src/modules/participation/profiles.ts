import type { Profile } from "./decide-by-rules.ts";

// #1045: the limits of an uncalled entry, per channel. A Room is read at its own pace, so an agent waits minutes; a
// call moves in seconds. Values proposed in the issue's plan and kept here only, so tuning one is a one-line change.

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

export type ProfileLimits = {
  /** After speaking, called or not, the agent does not enter on its own for this long. */
  cooldownMs: number;
  /** At most `count` uncalled entries within `windowMs`. */
  cap: { count: number; windowMs: number };
  /** A person's question no one answered for this long may be taken up by the agent. */
  questionWaitMs: number;
  /** Asked to be quiet, the agent does not enter on its own for this long; called by name, it still answers. */
  quietForMs: number;
};

export const PROFILES: Record<Profile, ProfileLimits> = {
  room: {
    cooldownMs: 10 * MINUTE,
    cap: { count: 3, windowMs: 60 * MINUTE },
    questionWaitMs: 5 * MINUTE,
    quietForMs: 60 * MINUTE,
  },
  call: {
    cooldownMs: 90 * SECOND,
    cap: { count: 4, windowMs: 30 * MINUTE },
    questionWaitMs: 10 * SECOND,
    quietForMs: 10 * MINUTE,
  },
};

/**
 * The classifier's score turns into an action only above these: a raised hand, which a person answers, from 0.80; speech
 * uncalled, which nobody can take back, only from 0.95. Proposed in #1045 and tuned by its evaluation scenes.
 */
export const THRESHOLDS = { raiseHand: 0.8, speak: 0.95 };
