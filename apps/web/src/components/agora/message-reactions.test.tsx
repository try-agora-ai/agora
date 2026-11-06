import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { MessageReactions } from "./message-reactions.tsx";

// fails if: the picker cannot be opened and a curated shortcut cannot be selected
it("a person opens the reaction picker and chooses a shortcut", async () => {
  const choices: unknown[] = [];
  render(
    <MessageReactions
      reactions={[]}
      userId="ada"
      nameOf={(id) => id}
      onChange={async (emoji, eventId) => {
        choices.push({ emoji, eventId });
      }}
    />,
  );
  expect(screen.queryByRole("button", { name: "Add reaction" })).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add reaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "👍 Understood" }));
  await waitFor(() => expect(choices).toEqual([{ emoji: "👍", eventId: expect.any(String) }]));
  expect(screen.queryByRole("button", { name: "👍 Understood" })).toBeNull();
});

// fails if: the extended palette omits a curated choice or keeps it outside the expandable picker
it("the plus offers exactly the ten additional reactions", async () => {
  const chosen: unknown[] = [];
  render(
    <MessageReactions
      reactions={[]}
      userId="ada"
      nameOf={(id) => id}
      onChange={async (emoji) => {
        chosen.push(emoji);
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add reaction" }));
  expect(screen.queryByRole("button", { name: "🎉 Congratulations" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "More reactions" }));
  const dialog = await screen.findByRole("dialog", { name: "Choose a reaction" });
  expect(dialog.querySelectorAll("button[aria-pressed]")).toHaveLength(16);
  fireEvent.click(screen.getByRole("button", { name: "🎉 Congratulations" }));
  await waitFor(() => expect(chosen).toEqual(["🎉"]));
});

// fails if: withdrawing one person's reaction sends the emoji again or removes someone else's reaction
it("a person removes only their own reaction, while readers see counts without reaction controls", async () => {
  const choices: unknown[] = [];
  const reactions = [
    { userId: "ada", emoji: "👍" as const },
    { userId: "bea", emoji: "👍" as const },
  ];
  const { rerender } = render(
    <MessageReactions
      reactions={reactions}
      userId="ada"
      nameOf={(id) => id}
      onChange={async (emoji) => {
        choices.push(emoji);
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "👍 2 reactions, including you. Remove reaction" }));
  await waitFor(() => expect(choices).toEqual([null]));
  rerender(<MessageReactions reactions={reactions} userId="reader" nameOf={(id) => id} />);
  expect(screen.getByRole("button", { name: "👍 2 reactions. React" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Add reaction" })).toBeNull();
});

// fails if: a failed request silently changes the reaction, or retry uses another operation id
it("a failed choice shows a retry that preserves its idempotency key", async () => {
  const sent: unknown[] = [];
  let attempts = 0;
  render(
    <MessageReactions
      reactions={[]}
      userId="ada"
      nameOf={(id) => id}
      onChange={async (emoji, eventId) => {
        sent.push({ emoji, eventId });
        attempts++;
        if (attempts === 1) throw new Error("offline");
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add reaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "✅ Done" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not save your reaction.");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]).toEqual(sent[0]);
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});
