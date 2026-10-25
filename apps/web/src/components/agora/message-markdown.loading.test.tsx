import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

// #457: the Markdown parser is a chunk of its own. Until it arrives, an agent's reply shows its text as written.

const REPLY = "## Launch risks\n\nThree things can **still** delay the review.";

// fails if: an agent's reply waits for the parser to show anything, or never shows formatted once it arrives
it("an agent's reply opened before the Markdown parser arrives shows its text, then the same reply formatted", async () => {
  // A module graph of its own, so no test before this one has loaded the parser yet.
  vi.resetModules();
  const { MessageBubble } = await import("./message-bubble.tsx");

  render(<MessageBubble side="start" actor="agent" state="default" authorName="Atlas" text={REPLY} />);

  const text = screen.getByTestId("message-text");
  expect(text.textContent).toBe(REPLY);
  expect(await within(text).findByRole("heading", { name: "Launch risks" })).toBeTruthy();
  expect(within(text).getByText("still").tagName).toBe("STRONG");
  expect(text.textContent).toBe("Launch risksThree things can still delay the review.");
});
