import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Mention } from "./mention.tsx";

// pen.dev: Conversation / Mention in design/spike-pen/agora.lib.pen; each test is one of its variants.

// fails if: in a message, an agent's mention loses the highlight or the Agent badge after it
it("Kind=Agent, Place=Message highlights the name and puts the Agent badge after it", () => {
  render(
    <Mention kind="agent" place="message">
      @Atlas
    </Mention>,
  );

  expect(screen.getByText("@Atlas")).toHaveAttribute("data-mention", "agent");
  expect(screen.getByText("@Atlas")).toHaveClass("bg-accent", "font-medium", "text-accent-foreground");
  expect(screen.getByText("Agent")).toBeInTheDocument();
});

// fails if: in a message, a person's mention loses the highlight or gets the Agent badge
it("Kind=Person, Place=Message highlights the name, without a badge", () => {
  render(
    <Mention kind="person" place="message">
      @Ana Souza
    </Mention>,
  );

  expect(screen.getByText("@Ana Souza")).toHaveAttribute("data-mention", "user");
  expect(screen.getByText("@Ana Souza")).toHaveClass("bg-accent", "text-accent-foreground");
  expect(screen.queryByText("Agent")).toBeNull();
});

// fails if: in the composer, the mention is more than the highlight behind the text the textarea shows
it("Place=Composer is only the highlight behind the text being written, without a badge", () => {
  render(
    <Mention kind="agent" place="composer">
      @Atlas
    </Mention>,
  );

  expect(screen.getByText("@Atlas")).toHaveAttribute("data-draft-mention", "agent");
  expect(screen.getByText("@Atlas")).toHaveClass("bg-accent", "text-transparent");
  expect(screen.queryByText("Agent")).toBeNull();
});
