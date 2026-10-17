import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { expect, it } from "vitest";
import { Composer, type ComposerHandle } from "./composer.tsx";

// pen.dev: Room / Composer in design/spike-pen/agora.lib.pen; each test is one of its states.
const noop = () => undefined;
const renderComposer = () => {
  const ref = createRef<ComposerHandle>();
  const { container } = render(
    <Composer
      ref={ref}
      roomName="launch-plan"
      onSend={noop}
      onDraftChange={noop}
      typingNames={[]}
      candidates={[]}
      onViewMembers={noop}
    />,
  );
  return { ref, composer: () => container.firstElementChild };
};
const write = (text: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: text } });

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
