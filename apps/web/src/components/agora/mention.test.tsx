import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { applyAppStyles } from "@/testing/styles.ts";
import { Mention } from "./mention.tsx";

// pen.dev: Conversation / Mention in design/spike-pen/agora.lib.pen; each test is one of its variants.

// fails if: in a message, an agent's mention loses its mention kind or the Agent badge after it
it("Kind=Agent, Place=Message identifies the mention and puts the Agent badge after it", () => {
  render(
    <Mention kind="agent" place="message">
      @Atlas
    </Mention>,
  );

  expect(screen.getByText("@Atlas")).toHaveAttribute("data-mention", "agent");
  expect(screen.getByText("Agent")).toBeInTheDocument();
});

// fails if: in a message, a person's mention loses its mention kind or gets the Agent badge
it("Kind=Person, Place=Message identifies the mention, without a badge", () => {
  render(
    <Mention kind="person" place="message">
      @Ana Souza
    </Mention>,
  );

  expect(screen.getByText("@Ana Souza")).toHaveAttribute("data-mention", "user");
  expect(screen.queryByText("Agent")).toBeNull();
});

// fails if: the draft mention duplicates the textarea's visible text, is rendered as a message mention or gets a badge
it("Place=Composer identifies a draft mention without a badge", () => {
  applyAppStyles();
  render(
    <Mention kind="agent" place="composer">
      @Atlas
    </Mention>,
  );

  expect(screen.getByText("@Atlas")).toHaveAttribute("data-draft-mention", "agent");
  expect(screen.getByText("@Atlas")).not.toHaveAttribute("data-mention");
  expect(getComputedStyle(screen.getByText("@Atlas")).color).toBe("rgba(0, 0, 0, 0)");
  expect(screen.queryByText("Agent")).toBeNull();
});
