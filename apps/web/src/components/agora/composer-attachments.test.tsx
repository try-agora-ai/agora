import type { AttachmentResponse } from "@agora/contracts";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { applyAppStyles } from "@/testing/styles.ts";
import { Composer, type ComposerAttach } from "./composer.tsx";

// #709 (c): files sent with a message. Only what the Room does with a file is faked: the composer's `onAttach`.
const noop = () => undefined;

const PLAN: AttachmentResponse = {
  id: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1",
  name: "Plan.md",
  kind: "md",
  sizeBytes: 6,
};

/** An `onAttach` the test answers by hand, one file at a time. */
function attachments() {
  const waiting: Array<{ file: File; answer: (result: Awaited<ReturnType<ComposerAttach>>) => void }> = [];
  const onAttach: ComposerAttach = (file) => new Promise((answer) => waiting.push({ file, answer }));
  return {
    onAttach,
    waiting,
    async answer(result: Awaited<ReturnType<ComposerAttach>>) {
      const next = waiting.shift();
      if (!next) throw new Error("no file is waiting");
      await act(async () => next.answer(result));
    },
  };
}

const renderComposer = (onAttach: ComposerAttach, onSend = vi.fn()) => {
  render(
    <Composer
      roomName="launch-plan"
      onSend={onSend}
      onDraftChange={noop}
      typingNames={[]}
      candidates={[]}
      onViewMembers={noop}
      onAttach={onAttach}
    />,
  );
  return onSend;
};

const message = () => screen.getByRole("textbox", { name: "Message" });
const chooser = () => screen.getByLabelText("Attach files");
const choose = (...files: File[]) => fireEvent.change(chooser(), { target: { files } });
const fileOf = (name: string, size = 6) => new File([new Uint8Array(size)], name);
const chips = () => screen.queryByRole("list", { name: "Attachments" });

// fails if: Attach files is not first in the bar, or is not the browser's own file chooser, reached by Tab
it("Attach files comes first in the bar, as the browser's file chooser reached by Tab", () => {
  renderComposer(attachments().onAttach);
  const actions = screen.getByRole("group", { name: "Message actions" });

  const first = actions.querySelector("input, button");
  expect(first).toBe(chooser());
  expect(chooser()).toHaveAttribute("type", "file");
  expect(chooser()).toHaveAttribute("multiple");
  expect(chooser()).not.toHaveAttribute("tabindex");
  expect(chooser().closest("label")).not.toBeNull();
});

// fails if: a chosen file is not sent to the Room at once, shown as a chip while it goes, or does not go with the message
it("a chosen file shows as a chip while it is sent, and goes with the message", async () => {
  const files = attachments();
  const onSend = renderComposer(files.onAttach);

  choose(fileOf("Plan.md"));
  expect(files.waiting.map((each) => each.file.name)).toEqual(["Plan.md"]);
  expect(within(chips() ?? document.body).getByRole("listitem")).toHaveTextContent("Plan.md");
  expect(within(chips() ?? document.body).getByRole("listitem")).toHaveAttribute("aria-busy", "true");
  await files.answer({ ok: true, attachment: PLAN });
  expect(within(chips() ?? document.body).getByRole("listitem")).toHaveAttribute("aria-busy", "false");

  fireEvent.change(message(), { target: { value: "See the plan" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));

  expect(onSend).toHaveBeenCalledWith("See the plan", { mentions: [], mentionSpans: [], attachments: [PLAN] });
  expect(chips()).not.toBeInTheDocument();
});

// fails if: a removed chip still goes with the message
it("Remove takes a file off the message", async () => {
  const files = attachments();
  const onSend = renderComposer(files.onAttach);
  choose(fileOf("Plan.md"));
  await files.answer({ ok: true, attachment: PLAN });

  fireEvent.click(screen.getByRole("button", { name: "Remove Plan.md" }));
  fireEvent.change(message(), { target: { value: "No plan" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));

  expect(onSend).toHaveBeenCalledWith("No plan", { mentions: [], mentionSpans: [] });
});

// fails if: a file the Room refused is not marked on its card, or the person is not told why (#1380: it stays on sight)
it("a file the Room refuses stays marked on its card and says why", async () => {
  const files = attachments();
  renderComposer(files.onAttach);
  choose(fileOf("Plan.md"));

  await files.answer({ ok: false, message: "Send a file of at most 10 MB." });

  expect(within(chips() ?? document.body).getByRole("listitem")).toHaveAttribute("data-state", "failed");
  expect(screen.getByRole("alert")).toHaveTextContent("Plan.md was not attached. Send a file of at most 10 MB.");
});

// fails if: a file over 10 MB, or of a type the Room does not take, is sent before being refused
it.each([
  ["Big.pdf", 10 * 1024 * 1024 + 1, "Big.pdf was not attached. Send a file of at most 10 MB."],
  [
    "run.sh",
    4,
    "run.sh was not attached. Send an image, a PDF, a text, Markdown or CSV file, or a Word, PowerPoint or Excel document.",
  ],
])("%s is refused before it is sent", (name, size, said) => {
  const files = attachments();
  renderComposer(files.onAttach);

  choose(fileOf(name, size));

  expect(files.waiting).toEqual([]);
  expect(screen.getByRole("alert")).toHaveTextContent(said);
});

// fails if: a file of exactly 10 MB, or an image named in capitals, is refused by the composer
it("a file of exactly 10 MB and an image named in capitals are sent", () => {
  const files = attachments();
  renderComposer(files.onAttach);

  choose(fileOf("Big.pdf", 10 * 1024 * 1024), fileOf("Board.JPEG"));

  expect(files.waiting.map((each) => each.file.name)).toEqual(["Big.pdf", "Board.JPEG"]);
});

// fails if: a sixth file goes with a message
it("a message takes at most 5 files", () => {
  const files = attachments();
  renderComposer(files.onAttach);

  choose(...["a", "b", "c", "d", "e", "f"].map((name) => fileOf(`${name}.md`)));

  expect(files.waiting.map((each) => each.file.name)).toEqual(["a.md", "b.md", "c.md", "d.md", "e.md"]);
  expect(screen.getByRole("alert")).toHaveTextContent("Attach at most 5 files to a message.");
});

// fails if: a message is sent while one of its files is still on its way, losing it
it("sending waits for the files still on their way, keeping the text", async () => {
  const files = attachments();
  const onSend = renderComposer(files.onAttach);
  choose(fileOf("Plan.md"));

  fireEvent.change(message(), { target: { value: "See the plan" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));

  expect(onSend).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("Wait for the files to finish attaching.");
  expect(message()).toHaveValue("See the plan");
});

// fails if: a file dropped on the composer, or pasted into the text, is not attached
it("a file dropped on the composer or pasted into the text is attached", () => {
  const files = attachments();
  renderComposer(files.onAttach);

  fireEvent.drop(message().closest("form") ?? document.body, { dataTransfer: { files: [fileOf("Drop.md")] } });
  fireEvent.paste(message(), { clipboardData: { files: [fileOf("Paste.png")] } });

  expect(files.waiting.map((each) => each.file.name)).toEqual(["Drop.md", "Paste.png"]);
});

const NOTES: AttachmentResponse = { ...PLAN, id: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2", name: "Notes.md" };

// fails if: one file's answer lands on another, a refusal takes both, or removing one takes the other
it("two files are each answered on their own, and removing one keeps the other", async () => {
  const files = attachments();
  const onSend = renderComposer(files.onAttach);
  expect(chips()).not.toBeInTheDocument();

  choose(fileOf("Plan.md"), fileOf("Notes.md"));
  const items = () => within(chips() ?? document.body).getAllByRole("listitem");
  expect(items().map((item) => item.querySelector("[data-slot=attaching]") !== null)).toEqual([true, true]);
  await files.answer({ ok: true, attachment: PLAN });
  expect(items().map((item) => item.getAttribute("aria-busy"))).toEqual(["false", "true"]);
  expect(items()[0]?.querySelector("[data-slot=attaching]")).toBeNull();
  await files.answer({ ok: true, attachment: NOTES });
  fireEvent.click(screen.getByRole("button", { name: "Remove Plan.md" }));
  fireEvent.change(message(), { target: { value: "Notes" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));

  expect(onSend).toHaveBeenCalledWith("Notes", { mentions: [], mentionSpans: [], attachments: [NOTES] });
});

// fails if: a refusal of one of two files takes the other off the message
it("a refusal of one of two files keeps the other", async () => {
  const files = attachments();
  renderComposer(files.onAttach);

  choose(fileOf("Plan.md"), fileOf("Notes.md"));
  await files.answer({ ok: false, message: "Try again in a moment." });

  expect(
    within(chips() ?? document.body)
      .getAllByRole("listitem")
      .map((item) => [item.textContent, item.getAttribute("data-state")]),
  ).toEqual([
    ["Plan.mdNot attached", "failed"],
    ["Notes.md", "attaching"],
  ]);
});

// fails if: a file removed while on its way comes back when the Room answers
it("a file removed while on its way does not come back", async () => {
  const files = attachments();
  renderComposer(files.onAttach);
  choose(fileOf("Plan.md"));

  fireEvent.click(screen.getByRole("button", { name: "Remove Plan.md" }));
  await files.answer({ ok: true, attachment: PLAN });

  expect(chips()).not.toBeInTheDocument();
});

// fails if: a refusal of a file already removed is still said
it("a refusal of a file removed while on its way says nothing", async () => {
  const files = attachments();
  renderComposer(files.onAttach);
  choose(fileOf("Plan.md"));

  fireEvent.click(screen.getByRole("button", { name: "Remove Plan.md" }));
  await files.answer({ ok: false, message: "Try again in a moment." });

  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

// fails if: dropping or pasting what is not a file is taken from the browser, so pasted text never reaches the message
it("dropping or pasting without files is left to the browser; with files the composer takes it", () => {
  const files = attachments();
  renderComposer(files.onAttach);
  const form = message().closest("form") ?? document.body;

  expect(fireEvent.dragOver(form)).toBe(false);
  expect(fireEvent.drop(form, { dataTransfer: { files: [] } })).toBe(true);
  expect(fireEvent.paste(message(), { clipboardData: { files: [] } })).toBe(true);
  expect(fireEvent.drop(form, { dataTransfer: { files: [fileOf("a.md")] } })).toBe(false);
  expect(fireEvent.paste(message(), { clipboardData: { files: [fileOf("b.md")] } })).toBe(false);
});

// fails if: a composer that cannot attach offers the clip, or takes a dropped or pasted file
it("without attaching, there is no clip and dropped or pasted files are left to the browser", () => {
  render(
    <Composer
      roomName="launch-plan"
      onSend={vi.fn()}
      onDraftChange={noop}
      typingNames={[]}
      candidates={[]}
      onViewMembers={noop}
    />,
  );
  const form = message().closest("form") ?? document.body;

  expect(screen.queryByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  expect(fireEvent.dragOver(form)).toBe(true);
  expect(fireEvent.drop(form, { dataTransfer: { files: [fileOf("a.md")] } })).toBe(true);
  expect(fireEvent.paste(message(), { clipboardData: { files: [fileOf("b.md")] } })).toBe(true);
});

// fails if: the same file cannot be chosen again after a choice or after it was removed
it("the file chooser is a new one after each choice and each removal", async () => {
  const files = attachments();
  renderComposer(files.onAttach);
  const first = chooser();

  choose(fileOf("Plan.md"));
  const second = chooser();
  await files.answer({ ok: true, attachment: PLAN });
  fireEvent.click(screen.getByRole("button", { name: "Remove Plan.md" }));

  expect(second).not.toBe(first);
  expect(chooser()).not.toBe(second);
});

// fails if: files given back do not show, show for a message without files, or replace files already attached
it("files given back show as chips, none for a message without files, and never over files already attached", async () => {
  const files = attachments();
  const props = {
    roomName: "launch-plan",
    onSend: noop,
    onDraftChange: noop,
    typingNames: [],
    candidates: [],
    onViewMembers: noop,
    onAttach: files.onAttach,
  };
  const { rerender } = render(<Composer {...props} filesBack={[]} />);
  expect(chips()).not.toBeInTheDocument();

  rerender(<Composer {...props} filesBack={[PLAN]} />);
  expect(
    within(chips() ?? document.body)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Plan.md"]);
  fireEvent.click(screen.getByRole("button", { name: "Remove Plan.md" }));
  choose(fileOf("Notes.md"));
  rerender(<Composer {...props} filesBack={[PLAN]} />);

  expect(
    within(chips() ?? document.body)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Notes.md"]);
});

// fails if: a message of files only is refused, or Send is enabled before a file is ready (#709, #1295)
it("a message of files only is sent with no text; with neither, Send is disabled", async () => {
  const files = attachments();
  const onSend = renderComposer(files.onAttach);
  const send = screen.getByRole("button", { name: "Send message" });

  fireEvent.change(message(), { target: { value: "   " } });
  expect(send).toBeDisabled();
  choose(fileOf("Plan.md"));
  expect(send).toBeDisabled();
  await files.answer({ ok: true, attachment: PLAN });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(send);

  expect(onSend).toHaveBeenCalledWith("", { mentions: [], mentionSpans: [], attachments: [PLAN] });
});

const imageOf = (name: string) => new File([new Uint8Array(6)], name, { type: "image/png" });
const PICTURE: AttachmentResponse = { ...PLAN, name: "photo.png", kind: "png" };

/** URL.createObjectURL and revokeObjectURL, which jsdom does not have, as spies that name each file's URL. */
function objectUrls() {
  let next = 0;
  const create = vi.fn((_file: Blob) => `blob:thumbnail-${++next}`);
  const revoke = vi.fn((_url: string) => undefined);
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
  return { create, revoke };
}

// fails if: an attached image shows only its name, has no fixed box, or a png/jpeg/gif/webp is told apart (#1297)
it.each(["photo.png", "photo.jpeg", "photo.JPG", "photo.gif", "photo.webp"])(
  "#1297: %s shows as a thumbnail of fixed size, with its name and Remove",
  (name) => {
    applyAppStyles();
    const urls = objectUrls();
    renderComposer(attachments().onAttach);
    choose(imageOf(name));

    const item = within(chips() ?? document.body).getByRole("listitem");
    const thumbnail = within(item).getByRole("img", { name });
    expect(thumbnail).toHaveAttribute("src", "blob:thumbnail-1");
    // #1380: it fills its card, a fixed box, cropped to it rather than stretched.
    expect(getComputedStyle(thumbnail)).toMatchObject({ width: "100%", height: "100%", objectFit: "cover" });
    expect(getComputedStyle(item)).toMatchObject({
      width: "calc(var(--spacing) * 20)",
      height: "calc(var(--spacing) * 20)",
    });
    expect(urls.create).toHaveBeenCalledTimes(1);
    expect(within(item).getByRole("button", { name: `Remove ${name}` })).toBeInTheDocument();
  },
);

// fails if: a file that is not an image gets a thumbnail instead of its card
it("#1297: a file that is not an image is a card with no thumbnail and no object URL", () => {
  const urls = objectUrls();
  renderComposer(attachments().onAttach);
  choose(fileOf("Plan.md"));

  expect(within(chips() ?? document.body).queryByRole("img")).toBeNull();
  expect(urls.create).not.toHaveBeenCalled();
});

// fails if: the thumbnail does not show that the image is still on its way, nor that the Room refused it
it("#1297: sending and refused show over the thumbnail; a refused image is not sent", async () => {
  objectUrls();
  const files = attachments();
  const onSend = renderComposer(files.onAttach);
  choose(imageOf("photo.png"), imageOf("chart.png"));
  const items = () => within(chips() ?? document.body).getAllByRole("listitem");

  expect(items().map((item) => item.querySelector("[data-slot=attaching]") !== null)).toEqual([true, true]);
  await files.answer({ ok: true, attachment: PICTURE });
  await files.answer({ ok: false, message: "Send a file of at most 10 MB." });

  expect(items().map((item) => item.querySelector("[data-slot=attaching]") !== null)).toEqual([false, false]);
  expect(items().map((item) => item.getAttribute("data-state"))).toEqual(["attached", "failed"]);
  expect(within(items()[1] ?? document.body).getByText("Not attached")).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("chart.png was not attached. Send a file of at most 10 MB.");
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));

  expect(onSend).toHaveBeenCalledWith("", { mentions: [], mentionSpans: [], attachments: [PICTURE] });
});

// fails if: a thumbnail's object URL is kept after it leaves the composer (removed, sent, or the composer gone)
it("#1297: the object URL is released when the image is removed, sent, or the composer goes", async () => {
  const urls = objectUrls();
  const files = attachments();
  const { unmount } = render(
    <Composer
      roomName="launch-plan"
      onSend={noop}
      onDraftChange={noop}
      typingNames={[]}
      candidates={[]}
      onViewMembers={noop}
      onAttach={files.onAttach}
    />,
  );
  choose(imageOf("one.png"));
  fireEvent.click(screen.getByRole("button", { name: "Remove one.png" }));
  expect(urls.revoke.mock.calls).toEqual([["blob:thumbnail-1"]]);

  choose(imageOf("two.png"));
  // one.png's answer comes first, and is dropped: it was removed while on its way.
  await files.answer({ ok: true, attachment: PICTURE });
  await files.answer({ ok: true, attachment: PICTURE });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(urls.revoke.mock.calls).toEqual([["blob:thumbnail-1"], ["blob:thumbnail-2"]]);

  choose(imageOf("three.png"));
  unmount();
  expect(urls.revoke.mock.calls).toEqual([["blob:thumbnail-1"], ["blob:thumbnail-2"], ["blob:thumbnail-3"]]);
});

const cardsOf = () => within(chips() ?? document.body).getAllByRole("listitem");

// fails if: a pasted image, a chosen image and a chosen file are not cards of one row inside the box, above Message
it("#1380: a pasted image, a chosen image and a chosen file are cards of one row inside the composer, above Message", () => {
  objectUrls();
  renderComposer(attachments().onAttach);

  choose(imageOf("chosen.png"), fileOf("payroll.xlsx"));
  fireEvent.paste(message(), { clipboardData: { files: [imageOf("pasted.png")] } });

  const row = chips();
  expect(message().closest("form")?.contains(row)).toBe(true);
  expect((row?.compareDocumentPosition(message()) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(cardsOf().map((card) => card.getAttribute("data-file-type"))).toEqual(["image", "spreadsheet", "image"]);
  expect(cardsOf().map((card) => within(card).queryByRole("img")?.getAttribute("src") ?? null)).toEqual([
    "blob:thumbnail-1",
    null,
    "blob:thumbnail-2",
  ]);
});

// fails if: a file's card does not draw its type, has no generic icon for an unknown one, or hides its full name
it.each([
  ["Plan.docx", "document"],
  ["payroll-november-2026.xlsx", "spreadsheet"],
  ["review.pptx", "presentation"],
  ["contract.pdf", "pdf"],
])("#1380: %s is a card with the %s icon and its full name", (name, type) => {
  renderComposer(attachments().onAttach);
  choose(fileOf(name));

  const [card] = cardsOf();
  expect(card).toHaveAttribute("data-file-type", type);
  expect(card?.querySelector(`[data-slot="file-icon"][data-file-type="${type}"]`)).not.toBeNull();
  expect(within(card ?? document.body).getByTitle(name)).toHaveTextContent(name);
  expect(within(card ?? document.body).getByRole("button", { name: `Remove ${name}` })).toHaveAttribute(
    "type",
    "button",
  );
});

// fails if: a file given back whose type the composer does not know has no generic icon
it("#1380: a file given back of an unknown type has the generic icon", () => {
  render(
    <Composer
      roomName="launch-plan"
      onSend={noop}
      onDraftChange={noop}
      typingNames={[]}
      candidates={[]}
      onViewMembers={noop}
      onAttach={attachments().onAttach}
      filesBack={[{ ...PLAN, name: "archive" }]}
    />,
  );

  expect(cardsOf()[0]?.querySelector('[data-slot="file-icon"][data-file-type="other"]')).not.toBeNull();
});

// fails if: a file the Room refused leaves no mark on its card, or goes with the message
it("#1380: a file on its way and a file the Room refused show it on their card; the refused one is not sent", async () => {
  const files = attachments();
  const onSend = renderComposer(files.onAttach);
  choose(fileOf("Plan.md"), fileOf("Notes.md"));

  expect(cardsOf().map((card) => card.getAttribute("data-state"))).toEqual(["attaching", "attaching"]);
  expect(cardsOf().map((card) => card.querySelector("[data-slot=attaching]") !== null)).toEqual([true, true]);
  await files.answer({ ok: false, message: "Try again in a moment." });
  await files.answer({ ok: true, attachment: NOTES });

  expect(cardsOf().map((card) => card.getAttribute("data-state"))).toEqual(["failed", "attached"]);
  expect(within(cardsOf()[0] ?? document.body).getByText("Not attached")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));

  expect(onSend).toHaveBeenCalledWith("", { mentions: [], mentionSpans: [], attachments: [NOTES] });
});

// fails if: many files wrap and grow the composer instead of scrolling sideways, or a card shrinks to fit
it("#1380: the row scrolls sideways, with cards of one square size", () => {
  applyAppStyles();
  objectUrls();
  renderComposer(attachments().onAttach);
  choose(imageOf("photo.png"), fileOf("Plan.md"));

  expect(getComputedStyle(chips() ?? document.body)).toMatchObject({ overflowX: "auto", flexWrap: "nowrap" });
  for (const card of cardsOf()) {
    expect(getComputedStyle(card)).toMatchObject({
      width: "calc(var(--spacing) * 20)",
      height: "calc(var(--spacing) * 20)",
      flexShrink: "0",
    });
  }
});
