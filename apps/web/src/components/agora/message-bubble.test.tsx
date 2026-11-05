import { fireEvent, isInaccessible, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { applyAppStyles } from "@/testing/styles.ts";
import { MessageBubble } from "./message-bubble.tsx";

// pen.dev: Conversation / Message bubble in design/spike-pen/agora.lib.pen; each test is one of its variants.
// Written long enough ago that a send still waiting is slow (#111: Sending… only after one second).
const longAgo = () => Date.now() - 5_000;

// fails if: Side=Start, State=Default loses the author over the bubble or shows a delivery status
it("Side=Start, State=Default, Actor=Person shows the author without a delivery status", () => {
  applyAppStyles();
  render(
    <MessageBubble side="start" actor="person" state="default" authorName="Bea Souza" text="The brief is ready." />,
  );

  expect(screen.getByRole("article")).toHaveAttribute("data-side", "start");
  expect(screen.getByText("Bea Souza")).toBeVisible();
  expect(getComputedStyle(screen.getByText("Bea Souza")).position).not.toBe("absolute");
  expect(screen.queryByText("Sending…")).toBeNull();
  expect(screen.queryByText("Not sent")).toBeNull();
});

// fails if: Side=End exposes the own name visually, hides it from screen readers, or shows a delivery status
it("Side=End, State=Default, Actor=Self keeps the name for screen readers only, and has no delivery status", () => {
  applyAppStyles();
  render(<MessageBubble side="end" actor="self" state="default" authorName="Ada Lovelace" text="Reading it now." />);

  expect(screen.getByRole("article")).toHaveAttribute("data-side", "end");
  const author = screen.getByText("Ada Lovelace");
  expect(screen.getAllByRole("paragraph")).toContain(author);
  expect(getComputedStyle(author)).toMatchObject({
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
  });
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

// fails if: State=Mentions you loses its state, exposes the screen-reader hint visually or hides it from screen readers
it("Side=Start, State=Mentions you exposes its state and says so to screen readers", () => {
  applyAppStyles();
  render(
    <MessageBubble side="start" actor="person" state="mentionsYou" authorName="Bea Souza" text="@Ada can you check?" />,
  );

  expect(screen.getByRole("article")).toHaveAttribute("data-state", "mentionsYou");
  expect(screen.getByRole("article")).toHaveAttribute("data-mentions-you", "true");
  const hint = screen.getByText("Mentions you");
  expect(isInaccessible(hint)).toBe(false);
  expect(getComputedStyle(hint)).toMatchObject({
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
  });
});

// fails if: Actor=Agent loses the Agent badge after the name
it("Side=Start, Actor=Agent shows the Agent badge after the agent's name", () => {
  render(<MessageBubble side="start" actor="agent" state="default" authorName="Atlas" text="Three risks remain." />);

  expect(screen.getByRole("article")).toHaveAttribute("data-actor", "agent");
  expect(screen.getByText("Atlas")).toContainElement(screen.getByText("Agent"));
});

// fails if: a message's files do not show under its text, or do not open the file by its address in the Room (#709)
it("a message's files show under its text, each a link that opens it", () => {
  render(
    <MessageBubble
      side="start"
      actor="person"
      state="default"
      authorName="Bea Souza"
      text="See the plan."
      attachments={[
        { id: "file_1", name: "Plan.md", kind: "md", sizeBytes: 6, href: "/api/rooms/room_1/attachments/file_1" },
        { id: "file_2", name: "Board.png", kind: "png", sizeBytes: 2048, href: "/api/rooms/room_1/attachments/file_2" },
      ]}
    />,
  );

  const list = screen.getByRole("list", { name: "Attachments" });
  const links = Array.from(list.querySelectorAll("a"), (link) => [
    link.textContent,
    link.getAttribute("href"),
    link.getAttribute("target"),
  ]);
  expect(links).toEqual([
    ["Plan.md", "/api/rooms/room_1/attachments/file_1", "_blank"],
    ["Board.png", "/api/rooms/room_1/attachments/file_2", "_blank"],
  ]);
});

// fails if: a message without files shows an empty list of attachments
it("a message without files shows no list of attachments", () => {
  render(<MessageBubble side="start" actor="person" state="default" authorName="Bea Souza" text="Hi." />);

  expect(screen.queryByRole("list", { name: "Attachments" })).not.toBeInTheDocument();
});

// fails if: a message of files only shows an empty line of text above its files (#709)
it("a message of files only shows its files and no empty text", () => {
  render(
    <MessageBubble
      side="end"
      actor="self"
      state="default"
      authorName="Ada Lovelace"
      text=""
      attachments={[
        { id: "file_1", name: "Plan.md", kind: "md", sizeBytes: 6, href: "/api/rooms/room_1/attachments/file_1" },
      ]}
    />,
  );

  expect(screen.queryByTestId("message-text")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Plan.md" })).toBeInTheDocument();
});

// fails if: a message with text and files loses its text
it("a message with text and files shows both", () => {
  render(
    <MessageBubble
      side="end"
      actor="self"
      state="default"
      authorName="Ada Lovelace"
      text="See it"
      attachments={[
        { id: "file_1", name: "Plan.md", kind: "md", sizeBytes: 6, href: "/api/rooms/room_1/attachments/file_1" },
      ]}
    />,
  );

  expect(screen.getByTestId("message-text")).toHaveTextContent("See it");
});

// fails if: a standalone answer with citations throws when no Sources panel callback was supplied
it("a standalone answer keeps its citations usable without a Sources panel callback", () => {
  const errors: string[] = [];
  const onError = (event: ErrorEvent) => {
    errors.push(event.message);
    event.preventDefault();
  };
  window.addEventListener("error", onError);
  try {
    render(
      <MessageBubble
        side="start"
        actor="agent"
        state="default"
        authorName="Atlas"
        text="The plan is ready :cite[1]."
        citations={[
          {
            number: 1,
            source: "notion",
            title: "Launch plan",
            snippet: "Ship on Friday.",
            href: "https://www.notion.so/launch-plan",
            location: null,
            deleted: false,
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "1 source" }));
    expect(errors).toEqual([]);
    expect(screen.getByRole("button", { name: "1 source" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("link", { name: "Source 1: Launch plan, Notion" })).toHaveAttribute(
      "href",
      "https://www.notion.so/launch-plan",
    );
  } finally {
    window.removeEventListener("error", onError);
  }
});
