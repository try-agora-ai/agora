import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { RoomMessage } from "./room-message.tsx";

const bubble = () => screen.getByTestId("message-text").parentElement;

// fails if: a message that was not sent loses the red border of the approved design, or a message still sending gets it
// jsdom does not load the Tailwind CSS, so the border is checked by the design token's classes.
it.each([
  { status: "failed" as const, red: true },
  { status: "sending" as const, red: false },
])("an own message with status $status has a red border: $red", ({ status, red }) => {
  render(
    <RoomMessage
      side="end"
      authorName="Ada Lovelace"
      text="Hello Bea"
      delivery={{ status, writtenAt: 0, onRetry: () => undefined }}
    />,
  );

  if (red) expect(bubble()).toHaveClass("border", "border-destructive");
  else expect(bubble()).not.toHaveClass("border-destructive");
});
