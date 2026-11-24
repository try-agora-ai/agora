import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AddReaction, MessageReactions } from "./message-reactions.tsx";

// #1304: closing the picker brings the focus back to "Add reaction", whose tip Radix places by watching its size.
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

// fails if: the picker cannot be opened and a curated shortcut cannot be selected
it("a person opens the reaction picker and chooses a shortcut", async () => {
  const choices: unknown[] = [];
  render(
    <AddReaction
      reactions={[]}
      userId="ada"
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
    <AddReaction
      reactions={[]}
      userId="ada"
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
    <AddReaction
      reactions={[]}
      userId="ada"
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

// fails if: groups mix emojis, lose plural/count/author names, or mark someone else's choice as the viewer's
it("reaction groups name their authors and let a person replace their choice with someone else's emoji", async () => {
  const choices: unknown[] = [];
  render(
    <MessageReactions
      reactions={[
        { userId: "ada", emoji: "👍" },
        { userId: "bea", emoji: "👍" },
        { userId: "cyd", emoji: "✅" },
      ]}
      userId="bea"
      nameOf={(id) => ({ ada: "Ada", cyd: "Cyd" })[id] ?? "Unknown"}
      onChange={async (emoji) => {
        choices.push(emoji);
      }}
    />,
  );
  const own = screen.getByRole("button", { name: "👍 2 reactions, including you. Remove reaction" });
  const other = screen.getByRole("button", { name: "✅ 1 reaction. React" });
  expect(own).toHaveAttribute("aria-pressed", "true");
  expect(own).toHaveAttribute("title", "Ada, You");
  expect(other).toHaveAttribute("aria-pressed", "false");
  expect(other).toHaveAttribute("title", "Cyd");
  fireEvent.click(other);
  await waitFor(() => expect(choices).toEqual(["✅"]));
});

// fails if: a pending save remains interactive, submits twice, or leaves the saving status/picker after success
it("saving disables all reaction controls until confirmation and then closes the picker", async () => {
  const held = Promise.withResolvers<void>();
  const choices: unknown[] = [];
  render(
    <MessageReactions
      reactions={[{ userId: "bea", emoji: "👀" }]}
      userId="ada"
      nameOf={() => "Bea"}
      onChange={async (emoji) => {
        choices.push(emoji);
        await held.promise;
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add reaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "More reactions" }));
  fireEvent.click(screen.getByRole("button", { name: "🎉 Congratulations" }));
  expect(screen.getByRole("status")).toHaveTextContent("Saving reaction…");
  for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "👀 Taking a look" }));
  expect(choices).toEqual(["🎉"]);
  await act(async () => {
    held.resolve();
  });
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Add reaction" })).toBeEnabled();
});

// fails if: the shortcut does not reflect the own reaction, or selecting it sends the emoji instead of withdrawal
it("choosing the own shortcut withdraws it and leaves the other shortcuts unpressed", async () => {
  const choices: unknown[] = [];
  render(
    <MessageReactions
      reactions={[
        { userId: "bea", emoji: "👍" },
        { userId: "ada", emoji: "✅" },
      ]}
      userId="ada"
      nameOf={() => "Ada"}
      onChange={async (emoji) => {
        choices.push(emoji);
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add reaction" }));
  expect(await screen.findByRole("button", { name: "✅ Done" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "👍 Understood" })).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(screen.getByRole("button", { name: "✅ Done" }));
  await waitFor(() => expect(choices).toEqual([null]));
});

// fails if: an extended choice cannot be withdrawn or the expanded palette survives closing the picker
it("an own extended choice is pressed, withdraws, and the palette reopens collapsed", async () => {
  const choices: unknown[] = [];
  render(
    <MessageReactions
      reactions={[{ userId: "ada", emoji: "🎉" }]}
      userId="ada"
      nameOf={() => "Ada"}
      onChange={async (emoji) => {
        choices.push(emoji);
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add reaction" }));
  const more = await screen.findByRole("button", { name: "More reactions" });
  expect(more).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(more);
  expect(more).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("button", { name: "🎉 Congratulations" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "😂 Laughing" })).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(more);
  expect(screen.queryByRole("button", { name: "🎉 Congratulations" })).toBeNull();
  fireEvent.click(more);
  fireEvent.click(screen.getByRole("button", { name: "🎉 Congratulations" }));
  await waitFor(() => expect(choices).toEqual([null]));
  fireEvent.click(screen.getByRole("button", { name: "Add reaction" }));
  expect(await screen.findByRole("button", { name: "More reactions" })).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("button", { name: "🎉 Congratulations" })).toBeNull();
});

// fails if: a message without reactions keeps an add button under it, beside the one of its action bar (#1304)
it("with no reaction yet, the reactions row shows nothing, even to whoever can react", () => {
  const { rerender } = render(
    <MessageReactions reactions={[]} userId="ada" nameOf={() => "Ada"} onChange={async () => undefined} />,
  );
  expect(screen.queryByRole("group", { name: "Reactions" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add reaction" })).toBeNull();
  rerender(
    <MessageReactions
      reactions={[{ userId: "bea", emoji: "👍" }]}
      userId="ada"
      nameOf={() => "Bea"}
      onChange={async () => undefined}
    />,
  );
  expect(screen.getByRole("button", { name: "Add reaction" })).toBeInTheDocument();
});

// fails if: a reader with no reactions is offered any control or an empty reaction group
it("a reader sees no reaction area until someone has reacted", () => {
  render(<MessageReactions reactions={[]} userId="ada" nameOf={() => "Ada"} />);
  expect(screen.queryByRole("group", { name: "Reactions" })).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

// fails if: dismissing the extended picker with Escape keeps the extra choices expanded when reopened
it("Escape closes an expanded picker and reopening starts with only shortcuts", async () => {
  render(<AddReaction reactions={[]} userId="ada" onChange={async () => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Add reaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "More reactions" }));
  expect(screen.getByRole("button", { name: "🎉 Congratulations" })).toBeVisible();
  fireEvent.keyDown(screen.getByRole("dialog", { name: "Choose a reaction" }), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Add reaction" }));
  expect(await screen.findByRole("button", { name: "More reactions" })).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("button", { name: "🎉 Congratulations" })).toBeNull();
});

// fails if: an agent is shown as unknown or its choice is attributed to the current person
it("an agent reaction names the agent and does not become the person's own choice", () => {
  render(
    <MessageReactions
      reactions={[{ agentId: "atlas", emoji: "🙏" }]}
      userId="ada"
      nameOf={(id) => (id === "atlas" ? "Atlas" : "Unknown person")}
    />,
  );
  const reaction = screen.getByRole("button", { name: "🙏 1 reaction. React" });
  expect(reaction.getAttribute("title")).toBe("Atlas");
  expect(reaction.getAttribute("aria-pressed")).toBe("false");
});

// fails if: "Add reaction" shows under every message at all times on a desktop, cluttering the conversation
it("Add reaction shows on hover of the message; reactions people gave stay in view", () => {
  render(
    <MessageReactions
      reactions={[{ emoji: "👍", userId: "bea" }]}
      userId="ada"
      nameOf={(id) => id}
      onChange={async () => undefined}
    />,
  );
  expect(screen.getByRole("button", { name: "Add reaction" }).getAttribute("data-reveal")).toBe("hover");
  expect(screen.getByRole("button", { name: /^👍 1 reaction/ }).getAttribute("data-reveal")).toBeNull();
});
