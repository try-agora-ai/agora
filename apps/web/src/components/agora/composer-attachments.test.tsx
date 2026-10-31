import type { AttachmentResponse } from "@agora/contracts";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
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

// fails if: a file the Room refused stays on the message, or the person is not told why
it("a file the Room refuses leaves the message and says why", async () => {
  const files = attachments();
  renderComposer(files.onAttach);
  choose(fileOf("Plan.md"));

  await files.answer({ ok: false, message: "Send a file of at most 10 MB." });

  expect(chips()).not.toBeInTheDocument();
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
      .map((item) => item.textContent),
  ).toEqual(["Notes.md"]);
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

// fails if: a message of files only is refused, or an empty one without files is sent (#709, founder's decision)
it("a message of files only is sent with no text; with neither, the composer asks for text", async () => {
  const files = attachments();
  const onSend = renderComposer(files.onAttach);

  fireEvent.change(message(), { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(onSend).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("Write a message before sending it.");
  choose(fileOf("Plan.md"));
  await files.answer({ ok: true, attachment: PLAN });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));

  expect(onSend).toHaveBeenCalledWith("", { mentions: [], mentionSpans: [], attachments: [PLAN] });
});
