import { expect, it } from "vitest";
import { conversationTitleOf } from "./conversation-title.ts";

// fails if: the title takes more than the first line, keeps stray spaces, passes the 80 characters of the contract
// (ConversationTitle), cuts a word in half when a space is near, or is empty for a message of files only
it.each([
  { text: "Plan the launch", file: undefined, title: "Plan the launch" },
  { text: "  Plan   the\tlaunch  ", file: undefined, title: "Plan the launch" },
  { text: "First line\nSecond line", file: undefined, title: "First line" },
  { text: "\n\nAfter blank lines", file: undefined, title: "After blank lines" },
  {
    text: `${"word ".repeat(20)}`,
    file: undefined,
    title: `${"word ".repeat(16).trim()}…`,
  },
  { text: "x".repeat(100), file: undefined, title: `${"x".repeat(79)}…` },
  { text: "", file: "Report.pdf", title: "Report.pdf" },
  { text: "   ", file: `${"y".repeat(90)}.pdf`, title: `${"y".repeat(79)}…` },
  { text: "", file: undefined, title: undefined },
  // Exactly the limit stays whole.
  { text: "x".repeat(80), file: undefined, title: "x".repeat(80) },
  // A word ending past half of the limit is where it cuts; one ending before it, or at nothing, cuts at the limit.
  { text: `${"a".repeat(40)} ${"b".repeat(60)}`, file: undefined, title: `${"a".repeat(40)}…` },
  { text: `${"a".repeat(39)} ${"b".repeat(60)}`, file: undefined, title: `${"a".repeat(39)} ${"b".repeat(39)}…` },
])("the title of $text with file $file is $title", ({ text, file, title }) => {
  expect(conversationTitleOf(text, file)).toBe(title);
});
