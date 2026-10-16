import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { WorkingLine } from "./working-line.tsx";

const line = () => screen.queryByRole("status", { name: "Agents working" });

// fails if: the line does not put the agents together as #19 says, one line for the whole Room, or shows with nobody
it.each([
  [[], null],
  [["Atlas"], "Atlas is writing…"],
  [["Atlas", "Iris"], "Atlas and Iris are writing…"],
  [["Atlas", "Iris", "Nova"], "Atlas, Iris and 1 more are writing…"],
  [["Atlas", "Iris", "Nova", "Orion"], "Atlas, Iris and 2 more are writing…"],
])("with %j working the line reads %j", (names, text) => {
  render(<WorkingLine names={names} placement="inline" />);

  if (text === null) expect(line()).toBeNull();
  else expect(line()).toHaveTextContent(text);
});

// fails if: the pinned line, above the composer when the conversation is scrolled up, loses its frame (pen.dev
// Placement=Pinned)
it("pinned, the line sits in its own frame; inline, it has none", () => {
  const { rerender } = render(<WorkingLine names={["Atlas"]} placement="pinned" />);
  expect(line()).toHaveAttribute("data-placement", "pinned");

  rerender(<WorkingLine names={["Atlas"]} placement="inline" />);
  expect(line()).toHaveAttribute("data-placement", "inline");
});
