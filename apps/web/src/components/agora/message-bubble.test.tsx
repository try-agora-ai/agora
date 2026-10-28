import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { MessageBubble } from "./message-bubble.tsx";

// pen.dev: Conversation / Message bubble in design/spike-pen/agora.lib.pen; each test is one of its variants.
// Written long enough ago that a send still waiting is slow (#111: Sending… only after one second).
const longAgo = () => Date.now() - 5_000;

// fails if: Side=Start, State=Default loses the author over the bubble or shows a delivery status
it("Side=Start, State=Default, Actor=Person shows the author without a delivery status", () => {
  render(
    <MessageBubble side="start" actor="person" state="default" authorName="Bea Souza" text="The brief is ready." />,
  );

  expect(screen.getByRole("article")).toHaveAttribute("data-side", "start");
  expect(screen.getByText("Bea Souza")).toHaveAttribute("data-author-visibility", "visible");
  expect(screen.queryByText("Sending…")).toBeNull();
  expect(screen.queryByText("Not sent")).toBeNull();
});

// fails if: Side=End, State=Default loses the author visibility state or shows a delivery status
it("Side=End, State=Default, Actor=Self keeps the name for screen readers only, and has no delivery status", () => {
  render(<MessageBubble side="end" actor="self" state="default" authorName="Ada Lovelace" text="Reading it now." />);

  expect(screen.getByRole("article")).toHaveAttribute("data-side", "end");
  expect(screen.getByText("Ada Lovelace")).toHaveAttribute("data-author-visibility", "screen-reader");
  expect(screen.queryByText("Sending…")).toBeNull();
  expect(screen.queryByText("Not sent")).toBeNull();
});

// fails if: State=Sending does not say Sending… under a slow send, or offers retry before the send has failed
it("Side=End, State=Sending says Sending… under the bubble, without a retry action", () => {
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
  expect(screen.getByRole("article")).toHaveAttribute("data-state", "sending");
  expect(screen.queryByText("Not sent")).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: State=Not sent loses its state or Try again, or Try again does not send it again
it("Side=End, State=Not sent has Not sent · Try again, which sends it again", () => {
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

  expect(screen.getByRole("article")).toHaveAttribute("data-state", "notSent");
  expect(screen.getByText("Not sent")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(retries).toEqual(["retry"]);
});

// fails if: State=Mentions you loses its state or the words a screen reader hears
it("Side=Start, State=Mentions you exposes its state and says so to screen readers", () => {
  render(
    <MessageBubble side="start" actor="person" state="mentionsYou" authorName="Bea Souza" text="@Ada can you check?" />,
  );

  expect(screen.getByRole("article")).toHaveAttribute("data-state", "mentionsYou");
  expect(screen.getByRole("article")).toHaveAttribute("data-mentions-you", "true");
  expect(screen.getByText("Mentions you")).toBeInTheDocument();
});

// fails if: Actor=Agent loses the Agent badge after the name
it("Side=Start, Actor=Agent shows the Agent badge after the agent's name", () => {
  render(<MessageBubble side="start" actor="agent" state="default" authorName="Atlas" text="Three risks remain." />);

  expect(screen.getByRole("article")).toHaveAttribute("data-actor", "agent");
  expect(screen.getByText("Atlas")).toContainElement(screen.getByText("Agent"));
});
