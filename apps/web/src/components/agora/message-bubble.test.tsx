import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { MessageBubble } from "./message-bubble.tsx";

// pen.dev: Conversation / Message bubble in design/spike-pen/agora.lib.pen; each test is one of its variants.
const bubble = () => screen.getByTestId("message-text").parentElement;
// Written long enough ago that a send still waiting is slow (#111: Sending… only after one second).
const longAgo = () => Date.now() - 5_000;

// fails if: Side=Start, State=Default loses the author over the bubble or shows a delivery status
it("Side=Start, State=Default, Actor=Person shows the author over a light bubble, without a status", () => {
  render(
    <MessageBubble side="start" actor="person" state="default" authorName="Bea Souza" text="The brief is ready." />,
  );

  expect(screen.getByRole("article")).toHaveAttribute("data-side", "start");
  expect(screen.getByText("Bea Souza")).not.toHaveClass("sr-only");
  expect(bubble()).toHaveClass("bg-muted");
  expect(screen.queryByText("Sending…")).toBeNull();
  expect(screen.queryByText("Not sent")).toBeNull();
});

// fails if: Side=End, State=Default shows the own name, uses the others' bubble or shows a delivery status
it("Side=End, State=Default, Actor=Self keeps the name for screen readers only, on the darker bubble", () => {
  render(<MessageBubble side="end" actor="self" state="default" authorName="Ada Lovelace" text="Reading it now." />);

  expect(screen.getByRole("article")).toHaveAttribute("data-side", "end");
  expect(screen.getByText("Ada Lovelace")).toHaveClass("sr-only");
  expect(bubble()).toHaveClass("bg-secondary");
  expect(screen.queryByText("Sending…")).toBeNull();
  expect(screen.queryByText("Not sent")).toBeNull();
});

// fails if: State=Sending does not say Sending… under a slow send, or gets the red border of a message not sent
it("Side=End, State=Sending says Sending… under the bubble, without the red border", () => {
  render(
    <MessageBubble
      side="end"
      actor="self"
      state="sending"
      writtenAt={longAgo()}
      authorName="Ada Lovelace"
      text="Hello Bea"
    />,
  );

  expect(screen.getByText("Sending…")).toBeVisible();
  expect(bubble()).not.toHaveClass("border-destructive");
});

// fails if: State=Not sent loses the red border or Try again, or Try again does not send it again
// jsdom does not load the Tailwind CSS, so the border is checked by the design token's classes.
it("Side=End, State=Not sent has the red border and Not sent · Try again, which sends it again", () => {
  const retries: string[] = [];
  render(
    <MessageBubble
      side="end"
      actor="self"
      state="notSent"
      onRetry={() => retries.push("retry")}
      authorName="Ada Lovelace"
      text="Hello Bea"
    />,
  );

  expect(bubble()).toHaveClass("border", "border-destructive");
  expect(screen.getByText("Not sent")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(retries).toEqual(["retry"]);
});

// fails if: State=Mentions you loses the ring of the primary color or the words a screen reader hears
it("Side=Start, State=Mentions you rings the bubble with the primary color and says so to screen readers", () => {
  render(
    <MessageBubble side="start" actor="person" state="mentionsYou" authorName="Bea Souza" text="@Ada can you check?" />,
  );

  expect(bubble()).toHaveClass("ring-1", "ring-primary");
  expect(screen.getByText("Mentions you")).toHaveClass("sr-only");
});

// fails if: Actor=Agent loses the Agent badge after the name
it("Side=Start, Actor=Agent shows the Agent badge after the agent's name", () => {
  render(<MessageBubble side="start" actor="agent" state="default" authorName="Atlas" text="Three risks remain." />);

  expect(screen.getByRole("article")).toHaveAttribute("data-actor", "agent");
  expect(screen.getByText("Atlas")).toContainElement(screen.getByText("Agent"));
});
