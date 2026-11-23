import { z } from "zod";

// #1232: a person tells the Agora team what broke or what is missing, from the profile menu. The API emails it to the
// team's address; without one configured, its routes answer 404 and the web offers nothing.

export const FeedbackKind = z.enum(["problem", "idea", "other"]);
export type FeedbackKind = z.infer<typeof FeedbackKind>;

/** The longest feedback, in characters: a few paragraphs, not a document. */
export const FEEDBACK_MAX_LENGTH = 4000;

/** Body of `POST /feedback`. */
export const FeedbackBody = z.strictObject({
  kind: FeedbackKind,
  text: z
    .string()
    .trim()
    .min(1, { error: "Write your feedback." })
    .max(FEEDBACK_MAX_LENGTH, { error: `Use at most ${FEEDBACK_MAX_LENGTH} characters.` }),
  /** The path of the web the person was on, as `location.pathname`: ids only, never a Room's name. */
  screen: z
    .string()
    .max(500)
    .regex(/^\/[^\s]*$/, { error: "screen must be a path of the web" }),
  /** The version of the web the person runs, written into the bundle by its build. */
  appVersion: z.string().min(1).max(64),
});
export type FeedbackBody = z.infer<typeof FeedbackBody>;

/** Response of `GET /feedback`: the team takes feedback. Without its address configured, the API answers 404. */
export const FeedbackAvailableResponse = z.strictObject({ available: z.literal(true) });
export type FeedbackAvailableResponse = z.infer<typeof FeedbackAvailableResponse>;
