import { expect, it } from "vitest";
import { countdown, humanize, previewOf } from "./approval-preview.ts";

// fails if: a Tool's names are shown raw instead of as words, or a casing is lost
it.each([
  ["create_issue", "Create issue"],
  ["createIssue", "Create issue"],
  ["send-message", "Send message"],
  ["channel_id", "Channel id"],
  ["title", "Title"],
])("humanize %s → %s", (name, expected) => {
  expect(humanize(name)).toBe(expected);
});

// fails if: a message-like text is not shown as the body to be sent, or an argument is dropped or changed
it("a message-like argument is the body; the others stay whole under readable labels, in order", () => {
  const preview = previewOf({ channel_id: "C1", text: "Hello team,\nwe ship today.", thread: { ts: 1 } });

  expect(preview.body).toEqual({ name: "text", label: "Text", text: "Hello team,\nwe ship today." });
  expect(preview.fields).toEqual([
    { name: "channel_id", label: "Channel id", value: "C1" },
    { name: "thread", label: "Thread", value: { ts: 1 } },
  ]);
});

// fails if: an empty or non-text "body" is shown as a message
it("without a message-like text, there is no body", () => {
  expect(previewOf({ body: "  ", title: "Bug" }).body).toBeNull();
  expect(previewOf({ content: { blocks: [] } }).body).toBeNull();
});

// fails if: the time left is not shown down to the second near the end, or goes below zero
it.each([
  [86_400_000 - 60_000, "23 h 59 min"],
  [245_000, "4 min 05 s"],
  [12_400, "12 s"],
  [-5_000, "0 s"],
])("countdown %i ms → %s", (ms, expected) => {
  expect(countdown(ms)).toBe(expected);
});
