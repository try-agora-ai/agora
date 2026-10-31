import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { applyAppStyles } from "@/testing/styles.ts";
import { AgentRow } from "./agent-row.tsx";
import { MentionOption } from "./mention-option.tsx";
import { MessageBubble } from "./message-bubble.tsx";

// #482: one Agent badge, the one of an agent's reply, wherever an agent's name has a badge.

/** What a badge looks like, read from the app's own styles. */
const look = (badge: HTMLElement) => {
  const style = getComputedStyle(badge);
  return {
    variant: badge.getAttribute("data-variant"),
    background: style.backgroundColor,
    color: style.color,
    height: style.height,
    radius: style.borderRadius,
    fontSize: style.fontSize,
    fontWeight: style.fontWeight,
    lineHeight: style.lineHeight,
  };
};

// fails if: the badge of the Room's agents or of the mention list looks other than the one of an agent's reply
it("the Agent badge of a reply, of a row of the Room's agents and of the mention list look the same", () => {
  applyAppStyles();
  render(
    <>
      <MessageBubble side="start" actor="agent" state="default" authorName="Atlas" text="Three risks remain." />
      <ul>
        <AgentRow name="Nova" archived={false} canRemove={false} busy={false} onRemove={() => undefined} />
      </ul>
      <MentionOption kind="agent" state="default" name="Iris" />
    </>,
  );

  const reply = within(screen.getByRole("article")).getByText("Agent");
  const row = within(screen.getByRole("listitem", { name: "Nova" })).getByText("Agent");
  const option = screen.getAllByText("Agent").find((badge) => badge !== reply && badge !== row);
  if (!option) throw new Error("the mention option has no Agent badge");

  // The prototype's badge: the agent's tint, the primary text, 20 px high, with the small radius and size of the badges.
  expect(look(reply)).toEqual({
    variant: "agent",
    background: "var(--agent-tint)",
    color: "var(--primary)",
    height: "calc(var(--spacing) * 5)",
    radius: "calc(var(--radius) * 0.6)",
    fontSize: "var(--text-xs)",
    fontWeight: "var(--font-weight-normal)",
    lineHeight: "var(--leading-normal)",
  });
  expect(look(row)).toEqual(look(reply));
  expect(look(option)).toEqual(look(reply));
});

// fails if: an agent archived in Library loses its Archived badge, or gets the Agent one
it("an archived agent's row keeps its Archived badge, outlined", () => {
  render(
    <ul>
      <AgentRow name="Nova" archived canRemove={false} busy={false} onRemove={() => undefined} />
    </ul>,
  );

  expect(screen.getByText("Archived")).toHaveAttribute("data-variant", "outline");
  expect(screen.queryByText("Agent")).toBeNull();
});
