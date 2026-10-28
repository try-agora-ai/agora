import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Composer } from "./composer.tsx";
import { MessageBubble } from "./message-bubble.tsx";
import { reportRenderError } from "./render-boundary.tsx";

// fails if: a reply's render exception removes its siblings or composer, or its error text reaches the log
it("a broken agent reply leaves other messages and the composer usable and logs no message text", () => {
  const secret = "private message content must stay out of logs";
  const original = String.prototype.replace;
  const broken = vi.spyOn(String.prototype, "replace").mockImplementation(function (this: string, ...args) {
    if (String(this) === secret) throw new Error(secret);
    return Reflect.apply(original, this, args);
  });
  const logged = vi.fn();
  vi.stubGlobal("reportError", logged);
  const sent: string[] = [];
  try {
    let uncaught: unknown;
    try {
      render(
        <>
          <MessageBubble side="start" actor="person" state="default" authorName="Bea" text="Still here" />
          <MessageBubble side="start" actor="agent" state="default" authorName="Atlas" text={secret} />
          <MessageBubble side="start" actor="agent" state="default" authorName="Metis" text="Also here" />
          <Composer
            roomName="Launch"
            onSend={(text) => sent.push(text)}
            onDraftChange={() => undefined}
            typingNames={[]}
            candidates={[]}
            onViewMembers={() => undefined}
          />
        </>,
        { onCaughtError: reportRenderError },
      );
    } catch (error) {
      uncaught = error;
    }
    expect(uncaught).toBeUndefined();
    expect(screen.queryByRole("alert")).toHaveTextContent("This message could not be displayed.");
    expect(screen.getByText("Still here")).toBeVisible();
    expect(screen.getByText("Also here")).toBeVisible();
    fireEvent.change(screen.getByRole("combobox", { name: "Message" }), { target: { value: "Continue" } });
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Message" }), { key: "Enter" });
    expect(sent).toEqual(["Continue"]);
    expect(logged.mock.calls).toEqual([[new Error("Agora render failed.")]]);
    expect(document.body.textContent).not.toContain(secret);
  } finally {
    broken.mockRestore();
    vi.unstubAllGlobals();
  }
});
