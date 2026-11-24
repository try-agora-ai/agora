import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { expect, it, vi } from "vitest";
import type { MentionTarget } from "@/lib/mentions.ts";
import { applyAppStyles } from "@/testing/styles.ts";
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
const mentionListOrThrow = () => screen.getByRole("listbox", { name: "Mention" });

// fails if: the mention action keeps a smaller hit area than Send while the shared action defaults stay unchanged.
it("Mention someone uses the same square control size as Send message", () => {
  applyAppStyles();
  renderComposer([JULIA]);
  const mention = getComputedStyle(screen.getByRole("button", { name: "Mention someone" }));
  const send = getComputedStyle(screen.getByRole("button", { name: "Send message" }));
  expect({ width: mention.width, height: mention.height }).toEqual({ width: send.width, height: send.height });
});

// fails if: typing takes room in the flow (it would move the conversation, #434), or paints over the conversation instead
// of lying under the box; or the feedback keeps an empty band above the box when there is nothing to say (#1297).
it("typing lies under the box, out of the flow; message feedback takes room only while it shows", () => {
  applyAppStyles();
  const ref = createRef<ComposerHandle>();
  render(
    <Composer
      ref={ref}
      roomName="launch-plan"
      onSend={noop}
      onDraftChange={noop}
      typingNames={["Julia Reis"]}
      candidates={[]}
      onViewMembers={noop}
    />,
  );
  const typing = screen.getByRole("status", { name: /^Typing$/ });
  const typingArea = typing.parentElement;
  const form = document.querySelector("form[data-slot=composer]");
  if (!typingArea || !form) throw new Error("No typing area");
  expect(form.nextElementSibling).toBe(typingArea);
  expect(getComputedStyle(typingArea)).toMatchObject({
    position: "absolute",
    top: "100%",
    height: "calc(var(--spacing) * 5)",
    backgroundColor: "var(--background)",
  });
  const feedback = form.previousElementSibling;
  if (!feedback) throw new Error("No message feedback area");
  expect(getComputedStyle(feedback).display).toBe("none");
  expect(feedback.contains(typing)).toBe(false);
  expect(feedback.contains(screen.getByRole("textbox", { name: "Message" }))).toBe(false);

  write("x".repeat(19_000));
  const textbox = screen.getByRole("textbox", { name: "Message" });
  const noteId = textbox.getAttribute("aria-describedby");
  if (!noteId) throw new Error("No message feedback description");
  const note = document.getElementById(noteId);
  if (!note) throw new Error("No message feedback");
  expect(feedback.contains(note)).toBe(true);
  expect(getComputedStyle(feedback).display).toBe("flex");
  expect(getComputedStyle(note)).toMatchObject({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  });
  const counter = screen.getByText("19,000 / 20,000", { exact: true });
  expect(getComputedStyle(counter)).toMatchObject({ color: "var(--muted-foreground)", flexShrink: "0" });
  expect(getComputedStyle(screen.getByText("Messages can have up to 20,000 characters.")).color).toBe(
    "var(--muted-foreground)",
  );

  const onViewAgents = vi.fn();
  act(() =>
    ref.current?.giveBack("", "Atlas is no longer available in this Room.", [], {
      label: "View Room agents",
      onClick: onViewAgents,
    }),
  );
  expect(feedback.contains(screen.getByRole("alert"))).toBe(true);
  expect(screen.getByRole("alert")).toHaveTextContent("Atlas is no longer available in this Room. View Room agents");
  const alertStyle = getComputedStyle(screen.getByRole("alert"));
  // jsdom preserves the compiled weight token; Chrome resolves it to its numeric value.
  expect(alertStyle.color).toBe("var(--destructive)");
  expect(alertStyle.fontWeight).toBe("var(--font-weight-medium)");
  const counterStyle = getComputedStyle(counter);
  expect(counterStyle.color).toBe("var(--destructive)");
  expect(counterStyle.fontWeight).toBe("var(--font-weight-medium)");
  const viewAgents = screen.getByRole("button", { name: "View Room agents" });
  const actionStyle = getComputedStyle(viewAgents);
  expect(actionStyle.textDecorationLine).toBe("underline");
  expect(actionStyle.fontWeight).toBe("var(--font-weight-medium)");
  fireEvent.click(viewAgents);
  expect(onViewAgents).toHaveBeenCalledOnce();
  expect(textbox).toHaveValue("x".repeat(19_000));
  expect(typing).toHaveTextContent("Julia Reis is typing…");
  write("x".repeat(20_001));
  expect(screen.getByRole("alert")).toHaveTextContent("This message is too long. Shorten it to send.");
  expect(screen.queryByRole("button", { name: "View Room agents" })).toBeNull();
  write("Keep this draft");
  act(() => ref.current?.giveBack("", "This message could not be sent."));
  expect(screen.getByRole("alert")).toHaveTextContent("This message could not be sent.");
  // A short refusal has no counter column: an empty flex child would still reserve the gap.
  expect(document.getElementById(noteId)?.children).toHaveLength(1);
});

// fails if: unrelated Composer renders scroll an open list back to the active option
it("typing updates preserve manual mention scrolling until the active option changes or the list reopens", () => {
  const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
  try {
    const candidates: MentionTarget[] = Array.from({ length: 20 }, (_, index) => ({
      type: "user",
      id: `user_person-${index}`,
      name: `Person ${index}`,
    }));
    const composer = (typingNames: string[]) => (
      <Composer
        roomName="launch-plan"
        onSend={noop}
        onDraftChange={noop}
        typingNames={typingNames}
        candidates={candidates}
        onViewMembers={noop}
      />
    );
    const { rerender } = render(composer([]));
    write("@");
    expect(screen.getAllByRole("option")).toHaveLength(20);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    rerender(composer(["Julia Reis"]));
    expect(screen.getByRole("listbox", { name: "Mention" })).toBeInTheDocument();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    write("@P");
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    press("ArrowDown");
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    rerender(composer([]));
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    press("ArrowUp");
    expect(scrollIntoView).toHaveBeenCalledTimes(3);
    press("Escape");
    expect(scrollIntoView).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole("button", { name: "Mention someone" }));
    expect(scrollIntoView).toHaveBeenCalledTimes(4);
    write("@Person 1");
    expect(scrollIntoView).toHaveBeenCalledTimes(5);
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(screen.getByRole("option", { name: "Person 1" }));
  } finally {
    scrollIntoView.mockRestore();
  }
});

// fails if: arrows do not scroll the selected option in both directions with nearest alignment and no animation
it.each(["textbox", "listbox"])("the %s scrolls each active mention into view once per arrow movement", (role) => {
  const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
  try {
    renderComposer(
      Array.from({ length: 20 }, (_, index) => ({
        type: "user",
        id: `user_person-${index}`,
        name: `Person ${index}`,
      })),
    );
    write("@");
    const control = screen.getByRole(role, { name: role === "textbox" ? "Message" : "Mention" });
    control.focus();
    for (const [key, name] of [
      ...Array.from({ length: 12 }, (_, index) => ["ArrowDown", `Person ${index + 1}`]),
      ["ArrowUp", "Person 11"],
      ["ArrowUp", "Person 10"],
    ]) {
      scrollIntoView.mockClear();
      fireEvent.keyDown(control, { key });
      const option = screen.getByRole("option", { name });
      expect(option).toHaveAttribute("aria-selected", "true");
      expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({
        block: "nearest",
        inline: "nearest",
        behavior: "instant",
      });
      expect(scrollIntoView.mock.contexts[0]).toBe(option);
    }
  } finally {
    scrollIntoView.mockRestore();
  }
});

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

// fails if: with nothing to send the Send button is enabled, or Enter shows an error (#1295)
it("with nothing to send, Send is disabled and Enter does nothing, without an error", () => {
  const { composer } = renderComposer();
  const send = screen.getByRole("button", { name: "Send message" });
  const message = screen.getByRole("textbox", { name: "Message" });

  expect(send).toBeDisabled();
  write("   \n ");
  expect(send).toBeDisabled();
  fireEvent.keyDown(message, { key: "Enter" });

  expect(message).toHaveValue("   \n ");
  expect(composer()).toHaveAttribute("data-state", "drafting");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(message).toHaveAttribute("aria-invalid", "false");
  write("Hi");
  expect(send).toBeEnabled();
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

// fails if: the mention button leaves the actions bar under the text, or loses its name or its place before Send
it("the actions bar under the text holds Mention someone, and Send message stays apart at its end", () => {
  renderComposer([JULIA]);
  const actions = screen.getByRole("group", { name: "Message actions" });
  expect(Array.from(actions.querySelectorAll("button"), (button) => button.getAttribute("aria-label"))).toEqual([
    "Mention someone",
  ]);
  const send = screen.getByRole("button", { name: "Send message" });
  expect(actions.contains(send)).toBe(false);
  expect(actions.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(
    screen.getByRole("textbox", { name: "Message" }).compareDocumentPosition(actions) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

// fails if: the @ of the actions bar does not open the same list as a typed @, or keyboard focus leaves Message
it("Mention someone opens the mention list by keyboard and keeps writing in Message", () => {
  renderComposer([JULIA]);
  const button = screen.getByRole("button", { name: "Mention someone" });
  button.focus();
  fireEvent.keyDown(button, { key: "Enter" });
  fireEvent.click(button);
  expect(mentionList()).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Julia Reis" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("@");
});

// fails if: an action shows only its icon, with no name for whoever reaches it by keyboard
it("focusing an action shows its name beside it", async () => {
  // jsdom has no ResizeObserver, which the tooltip's positioning asks for; nothing here depends on sizes.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = noop;
      unobserve = noop;
      disconnect = noop;
    },
  );
  try {
    renderComposer();
    act(() => screen.getByRole("button", { name: "Mention someone" }).focus());
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Mention someone");
  } finally {
    vi.unstubAllGlobals();
  }
});

// fails if: the composer's corner stops being its token, or its base height leaves the spacing scale (#481). Since
// 2026-11-13 the base is a minimum: Message grows with a long draft (founder's request).
it("the composer has the corner of its token, and its base height comes from the spacing scale", () => {
  applyAppStyles();
  const { composer } = renderComposer();

  const form = composer()?.querySelector("form");
  if (!form) throw new Error("No composer");
  const { borderRadius, minHeight } = getComputedStyle(form);
  expect({ borderRadius, minHeight }).toEqual({
    borderRadius: "var(--composer-radius)",
    minHeight: "calc(var(--spacing) * 28)",
  });
  expect(getComputedStyle(screen.getByRole("button", { name: "Send message" })).borderRadius).toBe(
    "calc(var(--radius) * 0.8)",
  );
});

// fails if: the Room's composer loses its mentions, or one where no one can be mentioned (Metis's tab, #762) still
// offers the mention button, the list on "@", or announces suggestions
it("a composer offers mentions, and one where no one can be mentioned offers none", () => {
  const ada = { type: "user" as const, id: "user_1", name: "Ada" };
  const { unmount } = render(
    <Composer
      roomName="launch-plan"
      onSend={noop}
      onDraftChange={noop}
      typingNames={[]}
      candidates={[ada]}
      onViewMembers={noop}
    />,
  );
  const box = () => screen.getByRole("textbox", { name: "Message" });
  expect(box()).toHaveAttribute("aria-autocomplete", "list");
  expect(box()).toHaveAttribute("aria-haspopup", "listbox");
  expect(screen.getByRole("button", { name: "Mention someone" })).toBeVisible();
  write("@");
  expect(screen.getByRole("status", { name: "Mention suggestions" })).toHaveTextContent("Mention suggestions open.");
  expect(screen.getByRole("listbox")).toBeVisible();
  unmount();

  render(
    <Composer
      roomName="Metis"
      onSend={noop}
      onDraftChange={noop}
      typingNames={[]}
      candidates={[ada]}
      onViewMembers={noop}
      mentionable={false}
    />,
  );
  write("@Ada");

  expect(box()).not.toHaveAttribute("aria-autocomplete");
  expect(box()).not.toHaveAttribute("aria-haspopup");
  expect(box()).not.toHaveAttribute("aria-controls");
  expect(screen.queryByRole("button", { name: "Mention someone" })).toBeNull();
  expect(screen.queryByRole("status", { name: "Mention suggestions" })).toBeNull();
  expect(screen.queryByRole("listbox")).toBeNull();
});

// fails if: a composer told to wait sends anyway, or loses the message instead of keeping it with why (#762)
it("a busy composer keeps the message and says why, and sends it once no longer busy", () => {
  const sent: string[] = [];
  const view = (busy?: string) => (
    <Composer
      roomName="Metis"
      onSend={(text) => sent.push(text)}
      onDraftChange={noop}
      typingNames={[]}
      candidates={[]}
      onViewMembers={noop}
      busy={busy}
    />
  );
  const { rerender } = render(view("Wait for Metis to answer."));
  write("And make it formal");
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });

  expect(sent).toEqual([]);
  expect(screen.getByRole("alert")).toHaveTextContent("Wait for Metis to answer.");
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("And make it formal");

  rerender(view());
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });
  expect(sent).toEqual(["And make it formal"]);
});

// fails if (#801): what comes back overwrites the draft, is dropped by it, or leaves an action of an earlier refusal
it("restore puts what was sent ahead of the draft, says why, and an empty draft takes it alone", () => {
  const { ref } = renderComposer();
  const box = () => screen.getByRole("textbox", { name: "Message" });
  act(() => ref.current?.restore("sent", "Couldn't start."));
  expect(box()).toHaveValue("sent");
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't start.");
  write("writing");
  act(() => ref.current?.restore("sent again", "Still no."));
  expect(box()).toHaveValue("sent again\n\nwriting");
});

it("restore takes away the action of the refusal before it", () => {
  const { ref } = renderComposer();
  act(() => ref.current?.giveBack("x", "Refused.", [], { label: "View Room agents", onClick: noop }));
  expect(screen.getByRole("button", { name: "View Room agents" })).toBeVisible();
  act(() => ref.current?.restore("y", "Couldn't start."));
  expect(screen.queryByRole("button", { name: "View Room agents" })).toBeNull();
});

// fails if (#801): a suggestion does not replace the draft, keeps an old warning, leaves the focus or the caret behind
it("fill replaces the draft, clears the warning and leaves the caret at its end, in focus", () => {
  const { ref } = renderComposer();
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  act(() => ref.current?.giveBack("x", "Refused."));
  expect(screen.getByRole("alert")).toHaveTextContent("Refused.");
  act(() => box.blur());
  act(() => ref.current?.fill("A question"));
  expect(box).toHaveValue("A question");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(box).toHaveFocus();
  expect(box.selectionStart).toBe("A question".length);
});

// fails if (#801): the composer of the home has a typing line, or another one loses it
it.each([
  [false, true],
  [true, false],
])("with compact %s, the typing row is there: %s", (compact, row) => {
  applyAppStyles();
  const { container } = render(
    <Composer
      compact={compact}
      roomName="x"
      placeholder="Ask"
      onSend={noop}
      onDraftChange={noop}
      typingNames={["Julia"]}
      candidates={[]}
      onViewMembers={noop}
    />,
  );
  expect(screen.queryAllByText(/Julia/).length > 0).toBe(row);
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveAttribute("placeholder", "Ask");
  // #1297: under the box, out of the flow, and only where others write.
  expect(
    container.querySelector("form")?.nextElementSibling?.contains(screen.queryByRole("status", { name: "Typing" })) ??
      false,
  ).toBe(row);
});

it("without a placeholder, the message names the Room", () => {
  renderComposer();
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveAttribute("placeholder", "Message launch-plan…");
});

// fails if (#801): a suggestion leaves the composer not knowing where the caret is, so what it says is not read as typed
it("fill puts the caret after the text, as typing would: a mention in it opens the list", () => {
  const { ref } = renderComposer([JULIA]);
  act(() => ref.current?.fill("@Ju"));
  expect(screen.getByRole("listbox")).toBeVisible();
});

// fails if: a draft longer than the composer's base height stays clipped, with its first lines scrolled out of view,
// instead of the field growing to show it (founder's request, 2026-11-13: follow ChatGPT's composer).
it("Message grows with the draft up to its ceiling and shrinks back when the draft is cleared", () => {
  let content = 0;
  vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(() => content);
  renderComposer();
  const message = screen.getByRole("textbox", { name: "Message" });
  content = 120;
  write("a line\n".repeat(5));
  expect(message.style.height).toBe("120px");
  content = 24;
  write("");
  expect(message.style.height).toBe("24px");
});

// fails if: the height follows the draft's length rather than its text, so a draft replaced by one as long but with
// more lines (a paste over a selection) stays clipped; review of #1067
it("Message grows when the draft is replaced by one as long with more lines", () => {
  let content = 0;
  vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(() => content);
  renderComposer();
  const message = screen.getByRole("textbox", { name: "Message" });
  content = 21;
  write("abcdefghij");
  expect(message.style.height).toBe("21px");
  content = 126;
  write("a\nb\nc\nd\ne\n");
  expect(message.style.height).toBe("126px");
});

// fails if: the height Message took for a draft stays when the field's width changes (a phone turned, a panel opened),
// clipping the draft or leaving empty lines; review of #1067
it("Message measures its height again when its width changes", () => {
  let content = 0;
  const observed: Array<() => void> = [];
  vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(() => content);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(react: () => void) {
        observed.push(react);
      }
      observe() {
        // The test fires the resize itself through `observed`; nothing to watch.
      }
      unobserve() {
        // Nothing was watched, so nothing to stop.
      }
      disconnect() {
        // Nothing was watched, so nothing to stop.
      }
    },
  );
  renderComposer();
  const message = screen.getByRole("textbox", { name: "Message" });
  content = 60;
  write("a line that wraps once the field is narrower");
  expect(message.style.height).toBe("60px");
  content = 100;
  act(() => {
    for (const react of observed) react();
  });
  expect(message.style.height).toBe("100px");
});

// fails if: a Room opened with a text of its own ("Ask Atlas: …") writes it over the draft kept there, untouched (#1231)
it("a text the Room opens with does not replace the draft kept there unless the person edits it", () => {
  const key = "agora:composer-draft:user_1:workspace_1:room_1";
  window.sessionStorage.setItem(key, "The draft from before");
  const { unmount } = render(
    <Composer
      roomName="launch-plan"
      onSend={noop}
      onDraftChange={noop}
      typingNames={[]}
      candidates={[]}
      onViewMembers={noop}
      initialText="What changed this week?"
      draftKey={key}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("What changed this week?");

  unmount();

  expect(window.sessionStorage.getItem(key)).toBe("The draft from before");
});

/** The nearest ancestor the mention list is positioned against: what it is drawn next to on the screen. */
function positionedAncestor(element: Element): Element | null {
  let parent = element.parentElement;
  while (parent && getComputedStyle(parent).position === "static") parent = parent.parentElement;
  return parent;
}

// fails if: the list hangs from the whole composer block (typing row, notes, attachments) and opens far above the box.
it("#1287: the mention list is drawn against the message box, with or without text before the @", () => {
  applyAppStyles();
  render(
    <Composer
      roomName="launch-plan"
      onSend={noop}
      onDraftChange={noop}
      typingNames={["Julia Reis"]}
      candidates={[JULIA]}
      onViewMembers={noop}
    />,
  );
  for (const text of ["@", "Hello @"]) {
    write(text);
    const list = screen.getByRole("listbox", { name: "Mention" });
    if (!list.parentElement) throw new Error("No floating mention list");
    const anchor = positionedAncestor(list.parentElement);
    const box = document.querySelector("[data-slot=composer]");
    expect(anchor?.contains(box ?? null)).toBe(true);
    expect(anchor?.contains(screen.getByRole("status", { name: /^Typing$/ }))).toBe(false);
    expect(anchor?.contains(screen.getByRole("status", { name: "Mention suggestions" }))).toBe(false);
  }
});

const placed = (box: { top: number; bottom: number }, windowHeight: number) => {
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(windowHeight);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 0, y: box.top, width: 600, height: box.bottom - box.top }),
  );
  renderComposer([JULIA]);
  write("@");
  const floating = screen.getByRole("listbox", { name: "Mention" }).parentElement;
  if (!floating) throw new Error("No floating mention list");
  return floating;
};

// fails if: the list always opens upward, over the top of a short window, or keeps its full height where it does not fit.
it.each([
  { name: "above the box, at full height, where it fits", box: { top: 600, bottom: 720 }, side: "top", maxHeight: 320 },
  {
    name: "below the box where the window has more room under it",
    box: { top: 40, bottom: 160 },
    side: "bottom",
    maxHeight: 320,
  },
  {
    name: "above, within the window, when neither side fits it whole",
    box: { top: 200, bottom: 320 },
    side: "top",
    maxHeight: 184,
  },
])("#1287: the mention list opens $name", ({ box, side, maxHeight }) => {
  try {
    const floating = placed(box, box.top === 200 ? 400 : 800);
    expect(floating).toHaveAttribute("data-side", side);
    expect(floating.style.maxHeight).toBe(`${maxHeight}px`);
  } finally {
    vi.restoreAllMocks();
  }
});

// fails if: the open list is joined to the message box again (#1297): as wide as it, against it, sharing its border
// and corners, flat on the Room, or the box loses its own corners while the list is open (#1303).
it.each([
  { side: "top", box: { top: 600, bottom: 720 }, near: "bottom" },
  { side: "bottom", box: { top: 40, bottom: 160 }, near: "top" },
] as const)(
  "#1303: the list opened at the $side is a popover card apart from the message box",
  ({ side, box, near }) => {
    applyAppStyles();
    try {
      const floating = placed(box, 800);
      expect(floating).toHaveAttribute("data-side", side);
      const list = getComputedStyle(floating);
      // A small gap from the box, at its start, narrower than it on a wide screen and on a phone too (#1303 review).
      expect(list.getPropertyValue(`margin-${near}`)).toBe("calc(var(--spacing) * 2)");
      expect(list.left).toBe("0px");
      expect(list.width).toBe("calc(var(--spacing) * 80)");
      expect(list.maxWidth).toBe("calc(100% - (calc(var(--spacing) * 8)))");
      // Its own corners, surface and elevation, from the design system's tokens. (jsdom drops the border shorthand, so
      // the card's border is checked in Chrome: see the pull request.)
      expect(list.borderRadius).toBe("calc(var(--radius) * 1.4)");
      expect(list.backgroundColor).toBe("var(--popover)");
      // shadow-dialog, the --shadow-dialog token (index.css).
      expect(list.getPropertyValue("--tw-shadow")).toBe("0 6px 24px var(--tw-shadow-color,rgb(0 0 0/0.08))");
      const form = document.querySelector("form[data-slot=composer]");
      if (!form) throw new Error("No message box");
      expect(getComputedStyle(form).borderRadius).toBe("var(--composer-radius)");
    } finally {
      vi.restoreAllMocks();
    }
  },
);

const NOVA: MentionTarget = { type: "agent", id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1", name: "Nova" };
const ATLAS: MentionTarget = { type: "agent", id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2", name: "Atlas" };
const BRUNO: MentionTarget = { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Bruno Lima" };

// fails if: the list mixes agents and people under no title, shows a title for a single kind, or reorders the rows the
// arrows walk through (#1303).
it("#1303: the list has an Agents and a People section only when it shows both", () => {
  renderComposer([NOVA, ATLAS, JULIA, BRUNO]);
  write("@");
  const list = screen.getByRole("listbox", { name: "Mention" });
  expect(within(list).getAllByRole("group")).toHaveLength(2);
  expect(within(list).getByRole("group", { name: "Agents" })).toContainElement(
    screen.getByRole("option", { name: /Nova/ }),
  );
  expect(within(list).getByRole("group", { name: "People" })).toContainElement(
    screen.getByRole("option", { name: /Julia Reis/ }),
  );
  const expectOrder = (names: string[]) => {
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(names.length);
    for (const [index, name] of names.entries()) expect(options[index]).toHaveTextContent(name);
  };
  expectOrder(["Nova", "Atlas", "Julia Reis", "Bruno Lima"]);
  press("ArrowDown");
  press("ArrowDown");
  expect(list).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: /Julia Reis/ }).id);

  write("@Ju");
  expect(within(mentionListOrThrow()).queryByRole("group")).toBeNull();
  expectOrder(["Julia Reis"]);
  write("@N");
  expect(within(mentionListOrThrow()).queryByRole("group")).toBeNull();
  expectOrder(["Nova"]);
});
