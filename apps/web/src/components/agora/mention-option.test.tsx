import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { MentionOption } from "./mention-option.tsx";

// pen.dev: Agents / Mention option in design/spike-pen/agora.lib.pen; each test is one of its variants.
const row = (name: string) => screen.getByText(name).closest("[data-state]");

// fails if: State=Active does not fill the row, or State=Default fills it
it("State=Active fills the row with the muted color, State=Default does not", () => {
  render(
    <>
      <MentionOption kind="agent" state="active" name="Atlas" />
      <MentionOption kind="person" state="default" name="Ana Souza" />
    </>,
  );

  expect(row("Atlas")).toHaveAttribute("data-state", "active");
  expect(row("Atlas")).toHaveClass("bg-muted");
  expect(row("Ana Souza")).toHaveAttribute("data-state", "default");
  expect(row("Ana Souza")).not.toHaveClass("bg-muted");
});

// fails if: Kind=Agent loses the Agent badge beside the name, or Kind=Person gets one
it("Kind=Agent shows the Agent badge beside the name, Kind=Person does not", () => {
  render(
    <>
      <MentionOption kind="agent" state="default" name="Atlas" />
      <MentionOption kind="person" state="default" name="Ana Souza" />
    </>,
  );

  expect(row("Atlas")).toHaveTextContent("AtlasAgent");
  expect(row("Ana Souza")).not.toHaveTextContent("Agent");
});
