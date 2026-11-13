import { WaitingOnYouResponse } from "@agora/contracts";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { expiryOf, WaitingOnYou } from "./waiting-on-you.tsx";

// ADR-0126: "Waiting on you" groups what needs the person, marks what was not seen, and opens where each item is.

const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const CHAT = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2";
const ATLAS = { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Atlas" };
const BEA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5", name: "Bea" };
const NOW = new Date("2026-11-13T10:00:00.000Z");

const waiting = WaitingOnYouResponse.parse({
  approvals: [
    {
      roomId: ROOM,
      roomName: "weekly-sync",
      approvalId: "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1",
      agent: ATLAS,
      requestedBy: BEA,
      toolName: "Linear",
      operation: "create_issue",
      createdAt: "2026-11-13T09:58:00.000Z",
      expiresAt: "2026-11-13T10:04:00.000Z",
    },
  ],
  agentsWaiting: [
    {
      roomId: CHAT,
      roomName: null,
      approvalId: "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2",
      agent: ATLAS,
      kind: "account",
      toolName: "Gmail",
      operation: "send_email",
      createdAt: "2026-11-13T09:58:00.000Z",
      expiresAt: "2026-11-13T12:00:00.000Z",
    },
  ],
  mentions: [
    {
      roomId: ROOM,
      roomName: "weekly-sync",
      seq: 9,
      author: { type: "user", ...BEA },
      snippet: "@Ada can you check?",
      createdAt: "2026-11-13T09:00:00.000Z",
      unread: true,
    },
    {
      roomId: ROOM,
      roomName: "weekly-sync",
      seq: 3,
      author: { type: "user", ...BEA },
      snippet: "# Launch plan\n- **@Ada** thanks, see [the doc](https://example.com)",
      createdAt: "2026-11-12T09:00:00.000Z",
      unread: false,
    },
  ],
  finishedRuns: [
    {
      roomId: ROOM,
      roomName: "weekly-sync",
      seq: 10,
      agent: ATLAS,
      status: "failed",
      snippet: null,
      createdAt: "2026-11-13T09:30:00.000Z",
      unread: true,
    },
    {
      roomId: ROOM,
      roomName: "weekly-sync",
      seq: 12,
      agent: ATLAS,
      status: "replied",
      snippet: "## Introducing AquaFlow 3\n*Made* for farms",
      createdAt: "2026-11-13T09:40:00.000Z",
      unread: false,
    },
  ],
  unread: 4,
});

const titles = (group: string) =>
  within(screen.getByRole("region", { name: new RegExp(`^${group}`) }))
    .getAllByRole("button")
    .map((button) => button.querySelector("span > span")?.textContent);

// fails if: an item lands in the wrong group, says the wrong thing, or a seen mention reads as unread
it("groups what waits on the person and marks what was not seen", () => {
  render(<WaitingOnYou waiting={waiting} now={NOW} onOpen={() => undefined} onRetry={async () => undefined} />);

  expect(titles("Approvals")).toEqual(["Atlas needs approval to create_issue in Linear"]);
  expect(screen.getByText("Expires in 4 min")).toBeTruthy();
  expect(titles("Agents waiting on you")).toEqual(["Atlas needs your Gmail account"]);
  expect(titles("Mentions")).toEqual(["Bea mentioned you in #weekly-sync", "Bea mentioned you in #weekly-sync"]);
  const mentions = within(screen.getByRole("region", { name: /^Mentions/ })).getAllByRole("button");
  expect(mentions.map((button) => within(button).queryByText("Unread") !== null)).toEqual([true, false]);
  expect(titles("Finished runs")).toEqual([
    "Atlas couldn't respond in #weekly-sync",
    "Atlas replied to you in #weekly-sync",
  ]);
});

// fails if: a preview shows the Markdown of the message instead of its text
it("previews mentions and finished runs as plain text", () => {
  render(<WaitingOnYou waiting={waiting} now={NOW} onOpen={() => undefined} onRetry={async () => undefined} />);

  expect(screen.getByText("Launch plan @Ada thanks, see the doc")).toBeTruthy();
  expect(screen.getByText("Introducing AquaFlow 3 Made for farms")).toBeTruthy();
});

// fails if: an item opens somewhere else than where it is, a conversation as a Room
it("opens the Room, or the person's conversation, of the item", async () => {
  const onOpen = vi.fn();
  render(<WaitingOnYou waiting={waiting} now={NOW} onOpen={onOpen} onRetry={async () => undefined} />);

  fireEvent.click(screen.getByRole("button", { name: /needs approval to create_issue/ }));
  fireEvent.click(screen.getByRole("button", { name: /needs your Gmail account/ }));
  expect(onOpen.mock.calls.map(([place]) => [place.roomId, place.roomName])).toEqual([
    [ROOM, "weekly-sync"],
    [CHAT, null],
  ]);
});

// fails if: nothing waiting shows an empty list instead of saying so, or a failed reading offers no retry
it("says when nothing waits, and offers to try again after a failure", async () => {
  const empty = { approvals: [], agentsWaiting: [], mentions: [], finishedRuns: [], unread: 0 };
  const { rerender } = render(
    <WaitingOnYou waiting={empty} now={NOW} onOpen={() => undefined} onRetry={async () => undefined} />,
  );
  expect(screen.getByRole("heading", { name: "Nothing is waiting on you" })).toBeTruthy();

  const onRetry = vi.fn(async () => undefined);
  rerender(<WaitingOnYou waiting="failed" now={NOW} onOpen={() => undefined} onRetry={onRetry} />);
  expect(screen.getByRole("alert").textContent).toContain("Couldn't load what's waiting on you.");
  fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
  expect(onRetry).toHaveBeenCalledTimes(1);
});

it.each([
  ["2026-11-13T10:04:00.000Z", "Expires in 4 min"],
  ["2026-11-13T12:00:00.000Z", "Expires in 2 h"],
  ["2026-11-13T09:59:00.000Z", "Expired"],
])("an approval expiring at %s reads %s", (at, expected) => {
  expect(expiryOf(at, NOW)).toBe(expected);
});
