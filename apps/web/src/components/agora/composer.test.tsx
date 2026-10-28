import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { expect, it } from "vitest";
import type { MentionTarget } from "@/lib/mentions.ts";
import { Composer, type ComposerHandle } from "./composer.tsx";

// pen.dev: Room / Composer in design/spike-pen/agora.lib.pen; each test is one of its states.
const noop = () => undefined;
const JULIA: MentionTarget = { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5", name: "Julia Reis" };
const renderComposer = (candidates: MentionTarget[] = []) => {
  const ref = createRef<ComposerHandle>();
  const { container } = render(
    <Composer
      ref={ref}
      roomName="launch-plan"
      onSend={noop}
      onDraftChange={noop}
      typingNames={[]}
      candidates={candidates}
      onViewMembers={noop}
    />,
  );
  return { ref, composer: () => container.firstElementChild };
};
const write = (text: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: text } });
const press = (key: string) => fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key });
const mentionList = () => screen.queryByRole("listbox", { name: "Mention" });

// fails if: the composer does not announce its mention list, its active option, or its closed state
it("the Message textbox announces the mention list and follows the active option until dismissed", () => {
  renderComposer([JULIA, { ...JULIA, name: "Ada Lovelace", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6" }]);
  const box = screen.getByLabelText("Message");
  expect(box).toHaveRole("textbox");
  expect(screen.queryByRole("status", { name: "Mention suggestions" })).toHaveTextContent(
    "Mention suggestions closed.",
  );
  expect(box).not.toHaveAttribute("aria-expanded");
  expect(box).toHaveAttribute("aria-autocomplete", "list");
  expect(box).toHaveAttribute("aria-haspopup", "listbox");
  expect(box).not.toHaveAttribute("aria-controls");
  expect(box).not.toHaveAttribute("aria-activedescendant");

  fireEvent.change(box, { target: { value: "@" } });
  expect(screen.queryByRole("status", { name: "Mention suggestions" })).toHaveTextContent("Mention suggestions open.");
  expect(box).toHaveAttribute("aria-controls", screen.getByRole("listbox", { name: "Mention" }).id);
  const first = screen.getByRole("option", { name: "Julia Reis" });
  expect(box).toHaveAttribute("aria-activedescendant", first.id);
  expect(first).toHaveAttribute("aria-selected", "true");

  fireEvent.keyDown(box, { key: "ArrowDown" });
  const next = screen.getByRole("option", { name: "Ada Lovelace" });
  expect(box).toHaveAttribute("aria-activedescendant", next.id);
  expect(next).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(box, { key: "Escape" });
  expect(screen.queryByRole("status", { name: "Mention suggestions" })).toHaveTextContent(
    "Mention suggestions closed.",
  );
  expect(box).not.toHaveAttribute("aria-expanded");
  expect(box).not.toHaveAttribute("aria-controls");
  expect(box).not.toHaveAttribute("aria-activedescendant");
});

// fails if: a scrollable mention list cannot receive keyboard focus or use the same selection keys as the textarea
it("the mention list is keyboard reachable and returns focus to Message when a suggestion is chosen", () => {
  renderComposer([JULIA, { ...JULIA, name: "Ada Lovelace", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6" }]);
  write("@");
  const list = screen.getByRole("listbox", { name: "Mention" });
  expect(list).toHaveAttribute("tabindex", "0");
  list.focus();
  expect(list).toHaveFocus();
  fireEvent.keyDown(list, { key: "ArrowDown" });
  expect(screen.getByRole("option", { name: "Ada Lovelace" })).toHaveAttribute("aria-selected", "true");
  expect(list).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "Ada Lovelace" }).id);
  fireEvent.keyDown(list, { key: "Enter" });
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("@Ada Lovelace ");
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
  expect(mentionList()).toBeNull();
});

// fails if: dismissing suggestions from the list drops keyboard focus out of the composer
it("Escape from the mention list returns focus to Message without choosing a suggestion", () => {
  renderComposer([JULIA]);
  write("@");
  const list = screen.getByRole("listbox", { name: "Mention" });
  list.focus();
  fireEvent.keyDown(list, { key: "Escape" });
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("@");
  expect(mentionList()).toBeNull();
});

// fails if: the composer does not name State=Empty or State=Drafting as the person writes and clears the text
it("State=Empty while nothing is written, State=Drafting with text", () => {
  const { composer } = renderComposer();
  expect(composer()).toHaveAttribute("data-state", "empty");

  write("The brief is ready.");
  expect(composer()).toHaveAttribute("data-state", "drafting");

  write("");
  expect(composer()).toHaveAttribute("data-state", "empty");
});

// fails if: sending nothing is not State=Error empty, with the line above that says what to fix
it("State=Error empty after sending nothing, with the line above the composer", () => {
  const { composer } = renderComposer();

  fireEvent.click(screen.getByRole("button", { name: "Send message" }));

  expect(composer()).toHaveAttribute("data-state", "errorEmpty");
  expect(screen.getByRole("alert")).toHaveTextContent("Write a message before sending it.");
});

// fails if: from 19,000 characters the composer is not State=Near limit, or over 20,000 not State=Error too long
it("State=Near limit from 19,000 characters and State=Error too long over 20,000", () => {
  const { composer } = renderComposer();

  write("a".repeat(19_000));
  expect(composer()).toHaveAttribute("data-state", "nearLimit");
  expect(screen.getByText("19,000 / 20,000")).toBeInTheDocument();

  write("a".repeat(20_001));
  expect(composer()).toHaveAttribute("data-state", "errorTooLong");
  expect(screen.getByRole("alert")).toHaveTextContent("This message is too long. Shorten it to send.");
});

// fails if: a message the API refused does not come back as State=Refused, with the API's reason above
it("State=Refused when the API gives a message back, with its reason above the composer", () => {
  const { ref, composer } = renderComposer();

  act(() => ref.current?.giveBack("Ask Nova", "Someone mentioned is no longer available in this Room."));

  expect(composer()).toHaveAttribute("data-state", "refused");
  expect(screen.getByRole("alert")).toHaveTextContent("Someone mentioned is no longer available in this Room.");
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Ask Nova");
});

// fails if: Esc does not close the list of the `@` being written, or a change to the draft after it keeps the list closed
it("Esc closes the mention list for the @ being written, until the draft changes", () => {
  renderComposer([JULIA]);

  write("@");
  expect(mentionList()).toBeInTheDocument();
  press("Escape");
  expect(mentionList()).not.toBeInTheDocument();

  write("@Jul");
  expect(mentionList()).toBeInTheDocument();
});

// fails if: moving the caret, with the draft unchanged, opens again the list closed with Esc (#499, round 2)
it("moving the caret with the arrows after Esc keeps the mention list closed", () => {
  renderComposer([JULIA]);
  write("@Jul");
  press("Escape");
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

  for (const [key, caret] of [
    ["ArrowLeft", 3],
    ["ArrowLeft", 2],
    ["ArrowRight", 3],
  ] as const) {
    press(key);
    box.setSelectionRange(caret, caret);
    fireEvent.select(box);
    expect(mentionList()).not.toBeInTheDocument();
  }
});

// fails if: the @ closed with Esc keeps a new @ written in the same place closed, after the old one was deleted (#495)
it.each([
  ["deleted", ""],
  ["replaced", "Hi"],
])("a new @ in the same place opens the list after the closed one was %s", (_how, between) => {
  renderComposer([JULIA]);
  write("@");
  press("Escape");

  write(between);
  write("@Jul");

  expect(mentionList()).toBeInTheDocument();
  press("Enter");
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("@Julia Reis ");
});

// fails if: the closed @ is matched by less than the text up to it, so a new @ after the same first letters stays closed
it("a new @ in the middle of the text opens the list after the closed one was deleted", () => {
  renderComposer([JULIA]);
  write("Hi @");
  press("Escape");

  write("Hi ");
  write("Hi @Jul");

  expect(mentionList()).toBeInTheDocument();
});

// fails if: a mention pasted over the closed one, with the same text before its @, inherits the Esc (#499, round 1)
it("a mention pasted over the closed one opens the list", () => {
  renderComposer([JULIA, { ...JULIA, id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Other Person" }]);
  write("@Other");
  press("Escape");
  expect(mentionList()).not.toBeInTheDocument();

  write("@Jul");

  expect(mentionList()).toBeInTheDocument();
  press("Enter");
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("@Julia Reis ");
});

// fails if: the closed @ is matched by its first word only, so a pasted name with the same first name stays closed (#499, round 2)
it("a mention pasted over the closed one with the same first name opens the list", () => {
  const smith: MentionTarget = { ...JULIA, id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7", name: "Julia Smith" };
  renderComposer([JULIA, smith]);
  write("@Julia Re");
  press("Escape");
  expect(mentionList()).not.toBeInTheDocument();

  write("@Julia Sm");

  expect(mentionList()).toBeInTheDocument();
  press("Enter");
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("@Julia Smith ");
});
