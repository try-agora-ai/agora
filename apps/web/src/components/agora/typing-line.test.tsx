import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { TypingLine } from "./typing-line.tsx";

const line = () => screen.getByRole("status", { name: "Typing" });

// fails if: from three people on, the line lists every name instead of two names and how many others
it.each([
  [["Bea Souza", "Carl Lima", "Dan Reis"], "Bea Souza, Carl Lima and 1 other are typing…"],
  [["Bea Souza", "Carl Lima", "Dan Reis", "Eve Lima"], "Bea Souza, Carl Lima and 2 others are typing…"],
])("from three people on, the line names two and counts the others: %j", (names, text) => {
  render(<TypingLine names={names} />);

  expect(line()).toHaveTextContent(text);
});
