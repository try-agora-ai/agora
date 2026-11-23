import { expect, it } from "vitest";
import { FEEDBACK_MAX_LENGTH, FeedbackBody } from "./feedback.ts";

// #1232: the feedback a person sends the Agora team from the profile menu.

const valid = { kind: "problem", text: "The Room did not load.", screen: "/rooms/room_1", appVersion: "abc123" };

const issuesOf = (body: unknown) => {
  const parsed = FeedbackBody.safeParse(body);
  return parsed.success ? parsed.data : parsed.error.issues.map((issue) => issue.message);
};

// fails if: the text is not trimmed, or a valid feedback is refused
it("takes a feedback with its kind, text, screen and version, the text trimmed", () => {
  expect(issuesOf({ ...valid, text: "  Idea: dark mode.  ", kind: "idea" })).toEqual({
    ...valid,
    kind: "idea",
    text: "Idea: dark mode.",
  });
});

// fails if: an empty or blank text, or one past the limit, gets through
it("refuses an empty text and one past the limit", () => {
  expect(issuesOf({ ...valid, text: "   " })).toEqual(["Write your feedback."]);
  expect(issuesOf({ ...valid, text: "a".repeat(FEEDBACK_MAX_LENGTH) })).toMatchObject({ kind: "problem" });
  expect(issuesOf({ ...valid, text: "a".repeat(FEEDBACK_MAX_LENGTH + 1) })).toEqual([
    `Use at most ${FEEDBACK_MAX_LENGTH} characters.`,
  ]);
});

// fails if: a kind outside the three, a screen that is not a path of the web, or a field the contract does not know
// gets through
it("refuses an unknown kind, a screen that is not a path and an unknown field", () => {
  expect(FeedbackBody.safeParse({ ...valid, kind: "bug" }).success).toBe(false);
  expect(FeedbackBody.safeParse({ ...valid, screen: "https://evil.test/" }).success).toBe(false);
  expect(FeedbackBody.safeParse({ ...valid, screen: "/rooms/a b" }).success).toBe(false);
  expect(FeedbackBody.safeParse({ ...valid, roomName: "Q3 plan" }).success).toBe(false);
});
