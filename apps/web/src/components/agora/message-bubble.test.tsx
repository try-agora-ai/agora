import { act, fireEvent, isInaccessible, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { applyAppStyles } from "@/testing/styles.ts";
import { MessageBubble } from "./message-bubble.tsx";

// #1304: an action's tip opens on focus, placed by Radix, which watches its size.
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    },
  );
});

// pen.dev: Conversation / Message bubble in design/spike-pen/agora.lib.pen; each test is one of its variants.
// Written long enough ago that a send still waiting is slow (#111: Sending… only after one second).
const longAgo = () => Date.now() - 5_000;

const COPY_SOURCE = {
  number: 1,
  source: "notion" as const,
  title: "Launch plan",
  snippet: "The launch is ready.",
  href: "https://notion.so/plan",
  location: null,
  deleted: false,
};

// jsdom cannot resolve var() in border shorthands; inspect the matching declarations of the real stylesheet.
function declarationsFor(element: Element, property: string) {
  const rules = document.querySelector<HTMLStyleElement>("style[data-app-styles]")?.sheet?.cssRules ?? [];
  return Array.from(rules).flatMap((rule) =>
    rule instanceof CSSStyleRule && rule.style.getPropertyValue(property) && element.matches(rule.selectorText)
      ? [rule.style.getPropertyValue(property)]
      : [],
  );
}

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
  expect(screen.queryByText("You")).toBeNull();
  expect(screen.queryByText("Mentions you")).toBeNull();
  expect(screen.queryByRole("button", { name: /sources?/ })).toBeNull();
  expect(screen.queryByText(/^v$/)).toBeNull();
});

// fails if: an own message keeps a visible avatar or name, loses its time, or a screen reader can no longer tell its author
it("an own message sits at the end with its time, and names its author only to a screen reader", () => {
  applyAppStyles();
  render(
    <MessageBubble
      side="end"
      actor="self"
      state="default"
      at="2026-10-02T10:00:00Z"
      authorName="Ada Lovelace"
      text="Reading it now."
    />,
  );

  const article = screen.getByRole("article");
  expect(getComputedStyle(article).justifyContent).toBe("flex-end");
  expect(article.querySelector('[data-slot="avatar"]')).toBeNull();
  expect(getComputedStyle(screen.getByText("Ada Lovelace")).position).toBe("absolute");
  expect(getComputedStyle(screen.getByText("You")).position).toBe("absolute");
  expect(isInaccessible(screen.getByText("Ada Lovelace"))).toBe(false);
  expect(article.querySelector("time")).toBeVisible();
  expect(getComputedStyle(article.querySelector("time")?.closest("div") ?? article).position).toBe("static");
  const column = screen.getByTestId("message-text").parentElement?.parentElement ?? article;
  expect(getComputedStyle(column).alignItems).toBe("flex-end");
  expect(screen.queryByText("Sending…")).toBeNull();
  expect(screen.queryByText("Not sent")).toBeNull();
});

// fails if: a grouped own message repeats its time, or offers it to neither pointer, keyboard nor screen reader
it("a grouped own message does not repeat its time, and shows it on hover or focus", () => {
  applyAppStyles();
  render(
    <MessageBubble
      side="end"
      actor="self"
      state="default"
      continuation
      at="2026-10-02T10:00:00Z"
      authorName="Ada Lovelace"
      text="Reading it now."
    />,
  );

  const article = screen.getByRole("article");
  const time = article.querySelector("time");
  expect(getComputedStyle(time?.closest("div") ?? article).position).toBe("absolute");
  const revealed = article.querySelector("[data-own-time]");
  expect(revealed).toHaveAttribute("aria-hidden", "true");
  expect(revealed?.textContent).toBe(time?.textContent);
  expect(getComputedStyle(revealed ?? article).opacity).toBe("0%");
  // jsdom has no pointer: hover was seen in the browser; focus goes through the real stylesheet here.
  act(() => screen.getByRole("button", { name: "Copy message" }).focus());
  expect(getComputedStyle(revealed ?? article).opacity).toBe("100%");
});

// fails if: anyone but an own grouped message with a time gets the time that shows on hover or focus
it.each([
  { name: "an own message opening a group", props: { side: "end", actor: "self", at: "2026-10-02T10:00:00Z" } },
  { name: "an own grouped message without a time", props: { side: "end", actor: "self", continuation: true } },
  {
    name: "another person's grouped message",
    props: { side: "start", actor: "person", continuation: true, at: "2026-10-02T10:00:00Z" },
  },
] as const)("$name has no such time", ({ props }) => {
  render(<MessageBubble {...props} state="default" authorName="Ada" text="Reading it now." />);
  expect(screen.getByRole("article").querySelector("[data-own-time]")).toBeNull();
});

const bar = () => screen.getByRole("group", { name: "Message actions" });
const rail = () => bar().parentElement ?? document.body;

// fails if: the bar lies over another person's bubble, or leaves the top of its free side (#1304)
it("another person's message has its action bar beside the bubble, level with its top", () => {
  applyAppStyles();
  render(<MessageBubble side="start" actor="person" state="default" authorName="Bea" text="oi" />);
  const bubble = screen.getByTestId("message-text").parentElement ?? document.body;
  expect(bubble).not.toContainElement(bar());
  expect(getComputedStyle(rail()).position).toBe("absolute");
  expect(getComputedStyle(rail()).left).toBe("100%");
  expect(getComputedStyle(rail()).top).toBe("0px");
  expect(getComputedStyle(bubble.parentElement ?? bubble).position).toBe("relative");
});

// fails if: the bar lies over an own bubble, or leaves the top of its free side (#1304)
it("an own message has its action bar beside the bubble, on the free side", () => {
  applyAppStyles();
  render(<MessageBubble side="end" actor="self" state="default" authorName="Ada" text="oi" />);
  const bubble = screen.getByTestId("message-text").parentElement ?? document.body;
  expect(bubble).not.toContainElement(bar());
  expect(getComputedStyle(rail()).position).toBe("absolute");
  expect(getComputedStyle(rail()).right).toBe("100%");
  expect(getComputedStyle(rail()).top).toBe("0px");
});

// fails if: an agent's reply has its bar anywhere but the end of its author line, over the text (#1304)
it("an agent's reply has its action bar at the end of its author line", () => {
  applyAppStyles();
  render(<MessageBubble side="start" actor="agent" state="default" authorName="Atlas" text="The plan is ready." />);
  const column = screen.getByText("Atlas").closest("div")?.parentElement ?? document.body;
  expect(getComputedStyle(column).position).toBe("relative");
  expect(getComputedStyle(rail()).position).toBe("absolute");
  expect(getComputedStyle(rail()).right).toBe("0px");
  expect(getComputedStyle(rail()).top).toBe("calc(var(--spacing) * -1)");
  expect(getComputedStyle(screen.getByTestId("message-text").closest("[data-message-body]") ?? column).position).toBe(
    "static",
  );
  // A long name wraps before the bar instead of going under it.
  expect(getComputedStyle(screen.getByText("Atlas").closest("div") ?? column).paddingRight).toBe(
    "calc(var(--spacing) * 25)",
  );
  // Even a name without spaces.
  expect(getComputedStyle(screen.getByText("Atlas").closest("p") ?? column).overflowWrap).toBe("anywhere");
});

// fails if: the actions leave their one bar, or Tab reaches them in another order than the bar shows (#1304)
it("the bar holds Add reaction, Copy and Copy link, in that order", () => {
  render(
    <MessageBubble
      side="start"
      actor="person"
      state="default"
      authorName="Bea"
      text="oi"
      link={LINK}
      addReaction={<button type="button">Add reaction</button>}
    />,
  );
  const names = within(bar())
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label") ?? button.textContent);
  expect(names).toEqual(["Add reaction", "Copy message", "Copy link"]);
  expect(screen.getAllByRole("group", { name: "Message actions" })).toHaveLength(1);
});

// fails if: the bar shows only after hover or focus no longer, or Escape leaves it open with the focus in it (#1304)
it("the bar shows on focus, and Escape hides it and brings the focus back to the message", () => {
  applyAppStyles();
  render(<MessageBubble side="start" actor="person" state="default" authorName="Bea" text="oi" link={LINK} />);
  expect(getComputedStyle(rail()).opacity).toBe("0%");
  const copy = screen.getByRole("button", { name: "Copy message" });
  act(() => copy.focus());
  expect(getComputedStyle(rail()).opacity).toBe("100%");
  expect(screen.getByRole("tooltip")).toHaveTextContent("Copy");
  fireEvent.keyDown(copy, { key: "Escape" });
  expect(screen.getByRole("article")).toHaveFocus();
  expect(getComputedStyle(rail()).opacity).toBe("0%");
  act(() => screen.getByRole("button", { name: "Copy link" }).focus());
  expect(getComputedStyle(rail()).opacity).toBe("100%");
});

// fails if: the words after a copy keep the bar in view after Escape, or Escape silences them (#1304)
it("Escape hides the bar while it says Copied, and the status keeps it", async () => {
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
  applyAppStyles();
  render(<MessageBubble side="start" actor="person" state="default" authorName="Bea" text="oi" />);
  const copy = screen.getByRole("button", { name: "Copy message" });
  act(() => copy.focus());
  fireEvent.click(copy);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Copied"));
  expect(getComputedStyle(rail()).opacity).toBe("100%");
  fireEvent.keyDown(copy, { key: "Escape" });
  expect(getComputedStyle(rail()).opacity).toBe("0%");
  expect(screen.getByRole("status")).toHaveTextContent("Copied");
});

// fails if: touch has no way to open the bar without hover, or Escape does not close it back to its button (#1304)
it("on touch, More actions opens the bar and Escape closes it", () => {
  render(<MessageBubble side="end" actor="self" state="default" authorName="Ada" text="oi" />);
  const more = screen.getByRole("button", { name: "More actions" });
  expect(more).toHaveAttribute("aria-expanded", "false");
  expect(rail()).not.toHaveAttribute("data-open");
  fireEvent.click(more);
  expect(more).toHaveAttribute("aria-expanded", "true");
  expect(rail()).toHaveAttribute("data-open", "true");
  const copy = screen.getByRole("button", { name: "Copy message" });
  act(() => copy.focus());
  fireEvent.keyDown(copy, { key: "Escape" });
  expect(more).toHaveAttribute("aria-expanded", "false");
  expect(more).toHaveFocus();
});

// fails if: a message with nothing to copy, link or react to shows an empty bar (#1304)
it("a message with no action has no bar", () => {
  render(
    <MessageBubble
      side="end"
      actor="self"
      state="default"
      authorName="Ada"
      text=""
      attachments={[{ id: "file_1", name: "Plan.md", kind: "md", sizeBytes: 6, href: "/file" }]}
    />,
  );
  expect(screen.queryByRole("group", { name: "Message actions" })).toBeNull();
  expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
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

// fails if: a message's files do not show, or do not open the file by its address in the Room (#709)
it("a message's files show with its text, each a link that opens it", () => {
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
    ["", "/api/rooms/room_1/attachments/file_2", "_blank"],
    ["Plan.mdMD · 1 KB", "/api/rooms/room_1/attachments/file_1", "_blank"],
  ]);
});

// fails if: a file's card loses its type or size, or its link stops being named by the file
it("a file shows as a card with its type and size, and the link is named by the file", () => {
  render(
    <MessageBubble
      side="end"
      actor="self"
      state="default"
      authorName="Ada"
      text=""
      attachments={[{ id: "file_1", name: "Plan.pdf", kind: "pdf", sizeBytes: 2_516_582, href: "/file_1" }]}
    />,
  );

  const link = screen.getByRole("link", { name: "Plan.pdf" });
  expect(link).toHaveTextContent("PDF · 2.4 MB");
  expect(link).toHaveAccessibleDescription("PDF · 2.4 MB");
  expect(link.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
});

// fails if: a file sits beside an image or another file, or the images do not come first
it.each([
  { actor: "self" as const, side: "end" as const, justify: "flex-end" },
  { actor: "person" as const, side: "start" as const, justify: "normal" },
])("$actor: images come first, then one file per line, on the message's side", ({ actor, side, justify }) => {
  applyAppStyles();
  render(
    <MessageBubble
      {...(actor === "self" ? { actor, side: "end" } : { actor, side: "start" })}
      state="default"
      authorName="Ada"
      text=""
      attachments={[
        { id: "file_1", name: "Plan.pdf", kind: "pdf", sizeBytes: 2048, href: "/file_1" },
        { id: "file_2", name: "Board.png", kind: "png", sizeBytes: 2048, href: "/file_2" },
        { id: "file_3", name: "Notes.docx", kind: "docx", sizeBytes: 2048, href: "/file_3" },
        { id: "file_4", name: "Wall.jpg", kind: "jpg", sizeBytes: 2048, href: "/file_4" },
      ]}
    />,
  );

  expect(screen.getByRole("article")).toHaveAttribute("data-side", side);
  const list = screen.getByRole("list", { name: "Attachments" });
  expect(getComputedStyle(list).justifyContent || "normal").toBe(justify);
  expect(getComputedStyle(list).flexWrap).toBe("wrap");
  const items = Array.from(list.children);
  expect(items.map((item) => item.querySelector("a")?.getAttribute("href"))).toEqual([
    "/file_2",
    "/file_4",
    "/file_1",
    "/file_3",
  ]);
  expect(items.map((item) => getComputedStyle(item).flexBasis)).toEqual(["auto", "auto", "100%", "100%"]);
  for (const item of items) {
    expect(getComputedStyle(item).display).toBe("flex");
    expect(getComputedStyle(item).justifyContent || "normal").toBe(justify);
  }
  const cards = [items[2]?.querySelector("a"), items[3]?.querySelector("a")];
  expect(cards.map((card) => card && getComputedStyle(card).width)).toEqual([
    "calc(var(--spacing) * 64)",
    "calc(var(--spacing) * 64)",
  ]);
});

// fails if: an image shows as a generic file, or a thumbnail that does not load leaves a broken image
it("an image shows as a thumbnail, and one that does not load as a file card", () => {
  render(
    <MessageBubble
      side="end"
      actor="self"
      state="default"
      authorName="Ada"
      text=""
      attachments={[{ id: "file_1", name: "Board.png", kind: "png", sizeBytes: 2048, href: "/file_1" }]}
    />,
  );

  const image = screen.getByRole("img", { name: "Board.png" });
  expect(image).toHaveAttribute("src", "/file_1");
  expect(screen.getByRole("link", { name: "Board.png" })).toContainElement(image);

  fireEvent.error(image);
  expect(screen.queryByRole("img", { name: "Board.png" })).toBeNull();
  expect(screen.getByRole("link", { name: "Board.png" })).toHaveTextContent("PNG · 2 KB");
});

// fails if: the card goes inside the colored bubble, or apart from its text on the other side
it("with text, the card sits above the bubble, on its side", () => {
  applyAppStyles();
  render(
    <MessageBubble
      side="end"
      actor="self"
      state="default"
      authorName="Ada"
      text="See it"
      attachments={[{ id: "file_1", name: "Plan.md", kind: "md", sizeBytes: 6, href: "/file_1" }]}
    />,
  );

  const list = screen.getByRole("list", { name: "Attachments" });
  const bubble = screen.getByTestId("message-text").parentElement ?? document.body;
  expect(bubble).not.toContainElement(list);
  expect(bubble.closest("[data-message-body]")?.parentElement).toContainElement(list);
  expect(list.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(getComputedStyle(list).justifyContent).toBe("flex-end");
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
  expect(screen.queryByRole("button", { name: "Copy message" })).toBeNull();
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

// fails if: Copy leaks internal citation marks or never announces success
it("Copy writes message text without internal citation marks and announces success", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  render(
    <MessageBubble
      side="start"
      actor="agent"
      state="default"
      authorName="Atlas"
      text="**Launch** :cite[1]"
      citations={[COPY_SOURCE]}
    />,
  );
  await screen.findByRole("link", { name: "Source 1: Launch plan, Notion" });
  const copy = screen.getByRole("button", { name: "Copy message" });
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  fireEvent.click(copy);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Copied"));
  expect(writeText.mock.calls).toEqual([["**Launch** "]]);
  // #1304: the bar says it in words, in place of its actions, and not with a check alone.
  expect(within(bar()).getByText("Copied", { selector: "[data-copied]" })).toBeVisible();
  expect(within(copy).queryByRole("img")).toBeNull();
  expect(screen.getByTestId("message-text")).not.toHaveTextContent(":cite[");
});

// fails if: clipboard rejection is unhandled, reports success or prevents retry
it("Copy reports a clipboard failure and can be retried", async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error("Clipboard denied")).mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  render(<MessageBubble side="end" actor="self" state="default" authorName="Ada" text="Confirm owners" />);
  fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Could not copy. Try again."));
  fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Copied"));
  expect(writeText.mock.calls).toEqual([["Confirm owners"], ["Confirm owners"]]);
});

// #1304: the reading width and, beside a long bubble, the action bar.
const PERSON_COLUMN = "calc(var(--container-2xl) + (calc(var(--spacing) * 25)))";

// fails if: others lose the left axis, own messages their end axis, the open agent body, light people surfaces or compact spacing
it.each([
  {
    actor: "person" as const,
    side: "start" as const,
    width: PERSON_COLUMN,
    background: "var(--muted)",
    top: "0",
    avatar: "person",
  },
  {
    actor: "self" as const,
    side: "end" as const,
    width: PERSON_COLUMN,
    background: "var(--message-own)",
    top: "0",
    avatar: null,
  },
  {
    actor: "agent" as const,
    side: "start" as const,
    width: "var(--container-4xl)",
    background: "rgba(0, 0, 0, 0)",
    top: "calc(var(--spacing) * 2)",
    avatar: "agent",
  },
])("$actor messages keep the approved reading surface", ({ actor, side, width, background, top, avatar }) => {
  applyAppStyles();
  render(
    <MessageBubble
      {...(actor === "self" ? { actor, side: "end" } : { actor, side: "start" })}
      state="default"
      authorName="Alex"
      text="The plan is ready."
    />,
  );
  const article = screen.getByRole("article");
  const body = screen.getByTestId("message-text").parentElement ?? article;
  const column = body.closest("[data-message-body]")?.parentElement ?? article;
  const heading = screen.getByText("Alex").closest("div") ?? article;
  const rowStyle = getComputedStyle(article);
  expect(rowStyle.display).toBe("flex");
  expect(rowStyle.gap).toBe("calc(var(--spacing) * 3)");
  expect(rowStyle.marginTop).toBe(top);
  expect(rowStyle.backgroundColor).toBe("rgba(0, 0, 0, 0)");
  const columnStyle = getComputedStyle(column);
  expect(columnStyle.display).toBe("flex");
  expect(columnStyle.position).toBe("relative");
  expect(columnStyle.maxWidth).toBe(width);
  expect(getComputedStyle(heading).display).toBe("flex");
  const bodyStyle = getComputedStyle(body);
  expect(bodyStyle.display).toBe("flex");
  expect(bodyStyle.backgroundColor).toBe(background);
  expect(declarationsFor(body, "border-color")).not.toContain("var(--destructive)");
  expect(getComputedStyle(body).getPropertyValue("--tw-ring-shadow")).toBe("");
  expect(article.querySelector('[data-slot="avatar"]')?.getAttribute("data-kind") ?? null).toBe(avatar);
  expect(getComputedStyle(body).paddingInline).toBe(actor === "agent" ? "" : "calc(var(--spacing) * 3)");
  expect(article).toHaveAttribute("data-side", side);
});

// fails if: an attachment-only message gains an empty colored or padded bubble
it("attachment-only messages have no empty background or padding", () => {
  applyAppStyles();
  render(
    <MessageBubble
      side="end"
      actor="self"
      state="default"
      authorName="Ada"
      text=""
      attachments={[{ id: "file_1", name: "Plan.md", kind: "md", sizeBytes: 6, href: "/file" }]}
    />,
  );
  const surface = screen.getByRole("list", { name: "Attachments" }).parentElement ?? document.body;
  expect(getComputedStyle(surface).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  expect(getComputedStyle(surface).paddingInline).toBe("");
});

// fails if: failed delivery loses its visual error boundary or ordinary messages acquire one
it("failed delivery keeps a destructive border around its message", () => {
  applyAppStyles();
  render(
    <MessageBubble
      side="end"
      actor="self"
      state="notSent"
      onRetry={() => undefined}
      authorName="Ada"
      text="Confirm owners"
    />,
  );
  const surface = screen.getByTestId("message-text").parentElement ?? document.body;
  expect(declarationsFor(surface, "border-color")).toContain("var(--destructive)");
  expect(declarationsFor(surface, "border-width")).toContain("1px");
});

// fails if: a mention or quote highlights a whole group instead of just the affected message
it("mentions and a quoted request retain their distinct visual highlight", () => {
  applyAppStyles();
  render(
    <>
      <MessageBubble side="start" actor="person" state="mentionsYou" authorName="Bea" text="@Ada review" />
      <MessageBubble side="end" actor="self" state="default" highlighted authorName="Ada" text="The original request" />
    </>,
  );
  const mentioned = screen.getByText("@Ada review").parentElement ?? document.body;
  expect(getComputedStyle(mentioned).getPropertyValue("--tw-ring-shadow")).toContain("1px");
  const quoted = screen.getByText("The original request").closest("article") ?? document.body;
  expect(getComputedStyle(quoted).backgroundColor).toBe("var(--accent)");
});

// fails if: an open reply loses version, time, request, run steps or collapsed source controls
it("an agent keeps its metadata, request, run and source controls outside its open body", () => {
  const onSources = vi.fn();
  const source = {
    number: 1,
    source: "notion" as const,
    title: "Launch plan",
    snippet: "Launch tomorrow",
    href: "https://notion.so/plan",
    location: null,
    deleted: false,
  };
  const props = {
    side: "start" as const,
    actor: "agent" as const,
    state: "default" as const,
    authorName: "Atlas",
    text: "Ready :cite[1]",
    agentVersion: 3,
    reply: { at: "2026-10-02T10:00:00Z", run: { durationMs: 12_000, steps: ["Checked the plan"] } },
    quote: <button type="button">Original request</button>,
    citations: [source],
    onSources,
  };
  const { rerender } = render(<MessageBubble {...props} />);
  expect(screen.getByTitle("The version of Atlas that wrote this reply")).toHaveTextContent("v3");
  expect(screen.getByRole("article").querySelector("time")).toHaveAttribute("datetime", "2026-10-02T10:00:00Z");
  expect(screen.getByRole("button", { name: "Original request" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Completed in 12 s" }));
  expect(screen.getByRole("list", { name: "Steps" })).toHaveTextContent("Checked the plan");
  expect(screen.getByRole("link", { name: "Source 1: Launch plan, Notion" })).toBeVisible();
  const one = screen.getByRole("button", { name: "1 source" });
  expect(one).toHaveAttribute("aria-expanded", "false");
  expect(one).not.toHaveAttribute("aria-controls");
  fireEvent.click(one);
  expect(onSources).toHaveBeenCalledOnce();
  rerender(
    <MessageBubble
      {...props}
      sourcesShown={{ expanded: true, controls: "source-list" }}
      citations={[source, { ...source, number: 2 }]}
    />,
  );
  expect(screen.getByRole("button", { name: "2 sources" })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("button", { name: "2 sources" })).toHaveAttribute("aria-controls", "source-list");
});

// fails if: highlighted mentions or the run next to an agent mention disappear during the layout change
it("person and agent mentions retain their names, and what waits stays out of the bubble", () => {
  render(
    <MessageBubble
      side="start"
      actor="person"
      state="default"
      authorName="Bea"
      text="@Ada ask @Atlas"
      mentionSpans={[
        { start: 0, end: 4, type: "user", id: "user_1" },
        { start: 9, end: 15, type: "agent", id: "agent_1" },
      ]}
      nameOf={(mention) => (mention.type === "user" ? "Ana" : "Metis")}
      below={<span>Queued</span>}
    />,
  );
  expect(screen.getByText("@Ana")).toBeVisible();
  expect(screen.getByText("@Metis")).toBeVisible();
  expect(screen.getByText("Queued")).toBeVisible();
  expect(screen.getByTestId("message-text").parentElement).not.toContainElement(screen.getByText("Queued"));
  expect(screen.getByText("@Ana")).toHaveAttribute("data-mention", "user");
  expect(screen.getByText("@Metis")).toHaveAttribute("data-mention", "agent");
});

// fails if: a mention of someone without a name now loses its place in the text
it("a mention without a current name shows as it was written", () => {
  render(
    <MessageBubble
      side="start"
      actor="person"
      state="default"
      authorName="Bea"
      text="@Ada ask @Atlas"
      mentionSpans={[
        { start: 0, end: 4, type: "user", id: "user_1" },
        { start: 9, end: 15, type: "agent", id: "agent_1" },
      ]}
      nameOf={() => undefined}
    />,
  );
  expect(screen.getByText("@Ada")).toHaveAttribute("data-mention", "user");
  expect(screen.getByText("@Atlas")).toHaveAttribute("data-mention", "agent");
});

// fails if: a settled message mounts a delayed delivery indicator after the first render
it("a settled message stays free of a delayed Sending indicator", async () => {
  vi.useFakeTimers();
  render(<MessageBubble side="end" actor="self" state="default" authorName="Ada" text="Delivered" />);
  try {
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.queryByText("Sending…")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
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

// fails if: the old gutter for Copy comes back and keeps a short message off its edge, or a long bubble can reach the
// bar beside it (#1304)
it.each(["person", "self"] as const)("a %s message keeps no gutter beside a short bubble", (actor) => {
  applyAppStyles();
  render(
    <MessageBubble
      {...(actor === "self" ? { actor, side: "end" } : { actor, side: "start" })}
      state="default"
      authorName="Alex"
      text="oi"
    />,
  );
  const body = screen.getByTestId("message-text").closest("[data-message-body]") ?? document.body;
  const column = body.parentElement ?? document.body;
  expect(getComputedStyle(column).paddingLeft).not.toBe("calc(var(--spacing) * 11)");
  expect(getComputedStyle(column).paddingRight).not.toBe("calc(var(--spacing) * 11)");
  expect(getComputedStyle(body).maxWidth).toBe("calc(100% - (calc(var(--spacing) * 25)))");
});

// fails if: grouped and escaped citations keep an internal marker or its escape when copied
it.each([
  { text: "Ready :cite[1, 2].", copied: "Ready ." },
  { text: String.raw`Ready \:cite[1].`, copied: "Ready ." },
  { text: String.raw`Path \\:cite[1].`, copied: String.raw`Path \\.` },
  { text: String.raw`Path \\\:cite[1].`, copied: String.raw`Path \\.` },
  { text: "A message without citations.", copied: "A message without citations." },
  { text: String.raw`\:cite[1]`, copied: "" },
  { text: String.raw`Folder \name :cite[1].`, copied: String.raw`Folder \name .` },
  { text: "A path ending in a backslash " + "\\", copied: "A path ending in a backslash " + "\\" },
])("Copy removes internal citations from $text", async ({ text, copied }) => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  render(
    <MessageBubble
      side="start"
      actor="agent"
      state="default"
      authorName="Atlas"
      text={text}
      citations={[COPY_SOURCE, { ...COPY_SOURCE, number: 2 }]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
  await waitFor(() => expect(writeText.mock.calls).toEqual([[copied]]));
});

// fails if: a person's literal citation-looking text is changed even though the Room never interprets it
it("Copy preserves citation-looking text written by a person", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  render(<MessageBubble side="end" actor="self" state="default" authorName="Ada" text="The syntax is :cite[1]." />);
  fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
  await waitFor(() => expect(writeText.mock.calls).toEqual([["The syntax is :cite[1]."]]));
});

// fails if: a Routine's request (ADR-0123) does not say which Routine sent it, beside its author
it("marks a request a Routine sent with the Routine's name", () => {
  render(
    <MessageBubble
      side="start"
      actor="person"
      state="default"
      authorName="Bea Souza"
      text="Summarize yesterday."
      routineName="Daily standup summary"
    />,
  );

  expect(screen.getByText("via Routine · Daily standup summary")).toBeVisible();
});

const LINK = "https://app.example/rooms/room_01?message=7";

// fails if: Copy link copies anything but the message's full address, or never confirms it (#1233)
it("Copy link copies the message's full address and confirms it", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  render(<MessageBubble side="start" actor="person" state="default" authorName="Bea" text="Hi" seq={7} link={LINK} />);

  const copyLink = screen.getByRole("button", { name: "Copy link" });
  fireEvent.click(copyLink);

  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Link copied"));
  expect(writeText.mock.calls).toEqual([[LINK]]);
  expect(within(bar()).getByText("Link copied", { selector: "[data-copied]" })).toBeInTheDocument();
  // The words stay a moment, then the actions are back.
  await waitFor(() => expect(within(bar()).queryByText("Link copied", { selector: "[data-copied]" })).toBeNull(), {
    timeout: 3_000,
  });
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

// fails if: a message of files only offers no link (#1233)
it("a message of files only still has Copy link, and no Copy", () => {
  render(
    <MessageBubble
      side="start"
      actor="person"
      state="default"
      authorName="Bea"
      text=""
      seq={7}
      link={LINK}
      attachments={[
        { id: "file_1", name: "Plan.md", kind: "md", sizeBytes: 6, href: "/api/rooms/room_01/attachments/file_1" },
      ]}
    />,
  );
  expect(screen.queryByRole("button", { name: "Copy message" })).toBeNull();
  expect(screen.getByRole("button", { name: "Copy link" })).toBeInTheDocument();
});

// fails if: a message without an address, as in a personal conversation, offers a link (#1233)
it("a message without a link has no Copy link", () => {
  render(<MessageBubble side="start" actor="person" state="default" authorName="Bea" text="Hi" seq={7} />);
  expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
});
