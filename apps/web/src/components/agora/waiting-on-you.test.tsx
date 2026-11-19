import { WaitingOnYouResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { formatTime } from "@/lib/date-format.ts";
import { expiryOf, storyLine, WaitingOnYou } from "./waiting-on-you.tsx";

// ADR-0126: "Waiting on you" says first what needs the person, with its actions in line, then the updates of each
// Room since they left, one line each, by day; the Rooms already read fold under "Earlier".

const QA = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const CHAT = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2";
const OLD = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c3";
const DARA = { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Dara" };
const PEDRO = { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2", name: "Pedro" };
const BEA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5", name: "Bea" };
// Local times, so "Today" and "Yesterday" hold in any time zone the tests run in.
const NOW = new Date(2026, 10, 13, 10, 0);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).toISOString();

const approval = {
  roomId: QA,
  roomName: "QA",
  approvalId: "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1",
  agent: PEDRO,
  requestedBy: BEA,
  toolName: "Linear",
  operation: "create_issue",
  createdAt: at(13, 9, 58),
  expiresAt: at(13, 13, 0),
};
const failure = {
  roomId: QA,
  roomName: "QA",
  agent: DARA,
  status: "failed" as const,
  runId: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1",
  count: 4,
  lastAt: at(13, 1, 55),
};

const ADA = { type: "user" as const, id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Ada" };
const mention = { roomId: OLD, roomName: "Launch", firstSeq: 8, count: 1, mentionedBy: [ADA], lastAt: at(13, 9, 45) };
const mentions = {
  ...mention,
  roomId: QA,
  roomName: "QA",
  count: 3,
  mentionedBy: [{ ...ADA, name: "Bea" }, ADA],
};

const waiting = WaitingOnYouResponse.parse({
  approvals: [approval],
  agentsWaiting: [
    {
      roomId: CHAT,
      roomName: null,
      approvalId: "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2",
      agent: DARA,
      kind: "account",
      toolName: "Gmail",
      operation: "send_email",
      createdAt: at(13, 9, 58),
      expiresAt: at(13, 12, 0),
    },
  ],
  failures: [failure],
  mentions: [mention, mentions],
  updates: [
    {
      roomId: QA,
      roomName: "QA",
      directWith: null,
      lastSeq: 40,
      firstUnreadSeq: 31,
      unread: 6,
      count: 6,
      people: ["Dara", "Bea"],
      story: [
        { name: "Dara", text: "## Checked the **CSV**: three rows are missing from the export" },
        { name: "Bea", text: "@Ada can you\nlook at the chart?" },
      ],
      lastAt: at(13, 9, 30),
    },
    {
      roomId: CHAT,
      roomName: null,
      directWith: null,
      lastSeq: 12,
      firstUnreadSeq: 10,
      unread: 3,
      count: 3,
      people: ["Metis"],
      story: [{ name: "Metis", text: "Here is the summary" }],
      lastAt: at(12, 18, 0),
    },
    {
      roomId: OLD,
      roomName: "Launch",
      directWith: null,
      lastSeq: 7,
      firstUnreadSeq: null,
      unread: 0,
      count: 2,
      people: ["Dara"],
      story: [{ name: "Dara", text: "Done" }],
      lastAt: at(12, 8, 0),
    },
  ],
  needsYou: 5,
  updatesSinceYouLeft: 9,
});

const noop = async () => undefined;
function renderWaiting(overrides: Partial<Parameters<typeof WaitingOnYou>[0]> = {}) {
  const props = {
    waiting,
    now: NOW,
    onOpen: vi.fn(),
    onRetry: vi.fn(noop),
    onDecide: vi.fn(async () => null),
    onRetryRun: vi.fn(async () => true),
    onMarkAllRead: vi.fn(noop),
    ...overrides,
  };
  return { ...render(<WaitingOnYou {...props} />), props };
}

const lines = (name: string) =>
  within(within(screen.getByRole("region", { name })).getByRole("list"))
    .getAllByRole("listitem")
    .map((item) => item.querySelector("[data-line]")?.textContent);

// fails if: the header counts updates as needing the person, or an item says the wrong thing
it("says how many things need the person and lists them, one line each", () => {
  renderWaiting();

  expect(screen.getByText("5 need you · 9 updates since you left")).toBeTruthy();
  expect(lines("Needs you")).toEqual([
    "Pedro wants to create issue in Linear · asked by Bea in #QA · expires in 3 h",
    "Dara needs your Gmail account in your conversation · expires in 2 h",
    `Dara couldn't respond 4× in #QA · last ${formatTime(new Date(failure.lastAt))}`,
    `Ada mentioned you in #Launch · ${formatTime(new Date(mention.lastAt))}`,
    `Bea, Ada mentioned you 3× in #QA · last ${formatTime(new Date(mention.lastAt))}`,
  ]);
});

// fails if: a direct mention (#1156) is not in "Needs you", or its "Open" does not reach its Room
it("lists a direct mention in Needs you and opens its Room", () => {
  const only = {
    ...waiting,
    approvals: [],
    agentsWaiting: [],
    failures: [],
    mentions: [mention],
    updates: [],
    needsYou: 1,
  };
  const { props } = renderWaiting({ waiting: only });

  expect(lines("Needs you")).toEqual([`Ada mentioned you in #Launch · ${formatTime(new Date(mention.lastAt))}`]);
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ roomId: OLD, roomName: "Launch" }));
});

// fails if: an action of a line does not reach what it stands for, or a decline loses its reason
it("approves, declines with a reason, retries and opens from the line", async () => {
  const { props } = renderWaiting();

  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(props.onDecide).toHaveBeenCalledWith(approval, { decision: "approve" }));

  fireEvent.click(screen.getByRole("button", { name: "Decline" }));
  fireEvent.change(screen.getByRole("textbox", { name: /Why\?/ }), { target: { value: "Use Mobile" } });
  fireEvent.click(screen.getByRole("button", { name: "Decline" }));
  await waitFor(() =>
    expect(props.onDecide).toHaveBeenLastCalledWith(approval, { decision: "decline", reason: "Use Mobile" }),
  );

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(props.onRetryRun).toHaveBeenCalledWith(failure));

  const [openWaiting] = screen.getAllByRole("button", { name: "Open" });
  if (!openWaiting) throw new Error("no Open on the waiting agent's line");
  fireEvent.click(openWaiting);
  expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ roomId: CHAT, roomName: null }));
});

// fails if: a decision that failed says nothing
it("says when a decision could not be sent", async () => {
  renderWaiting({ onDecide: vi.fn(async () => "Couldn't send the decision. Try again.") });

  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(await screen.findByText("Couldn't send the decision. Try again.")).toBeTruthy();
});

// fails if: updates are not one row per Room by day, show a paragraph or Markdown, or a read Room is not folded
it("lists the updates of each Room by day as one-line stories, and folds the Rooms already read", () => {
  const { props } = renderWaiting();

  const updates = screen.getByRole("region", { name: "Updates" });
  expect(
    within(updates)
      .getAllByRole("heading")
      .map((heading) => heading.textContent),
  ).toEqual(["Updates", "Today", "Yesterday"]);
  const row = within(within(updates).getByRole("list", { name: "Today" })).getByRole("button");
  expect(row.textContent).toContain("#QA");
  expect(row.textContent).toContain("Dara, Bea");
  expect(row.textContent).toContain("6");
  const story = row.querySelector("[data-line]");
  expect(story?.textContent).toBe("Dara: Checked the CSV: three rows are… → Bea: @Ada can you look at the…");
  expect(story?.children).toHaveLength(0);
  const yesterday = within(updates).getByRole("list", { name: "Yesterday" });
  expect(within(yesterday).getByRole("button").textContent).toContain("Your conversation with Metis");

  const earlier = screen.getByRole("button", { name: /Earlier/ });
  expect(earlier.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("#Launch")).toBeNull();
  fireEvent.click(earlier);
  fireEvent.click(screen.getByRole("button", { name: /#Launch/ }));
  expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ roomId: OLD }));

  fireEvent.click(row);
  expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ roomId: QA, roomName: "QA" }));
});

// fails if: a direct message's line is not by the other person's name, or does not open the direct message itself
it("lists a direct message in Updates by the other person's name and opens it", () => {
  const DIRECT = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c9";
  const { props } = renderWaiting({
    waiting: {
      ...waiting,
      updates: [
        {
          roomId: DIRECT,
          roomName: null,
          directWith: { id: BEA.id, name: "Bea" },
          lastSeq: 5,
          firstUnreadSeq: 4,
          unread: 2,
          count: 2,
          people: ["Bea"],
          story: [
            { name: "Bea", text: "Lunch?" },
            { name: "Bea", text: "At noon" },
          ],
          lastAt: at(13, 9, 50),
        },
      ],
      updatesSinceYouLeft: 2,
    },
  });

  const row = within(screen.getByRole("list", { name: "Today" })).getByRole("button");
  expect(row.textContent).toBe("Bea2Bea: Lunch? → Bea: At noon");
  fireEvent.click(row);
  expect(props.onOpen).toHaveBeenCalledWith(
    expect.objectContaining({ roomId: DIRECT, directWith: { id: BEA.id, name: "Bea" } }),
  );
});

// fails if: "Mark all read" does not reach the action, or shows when nothing is unread
it("marks every update read in one click, offered only when there is something unread", async () => {
  const { props, rerender } = renderWaiting();
  fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
  await waitFor(() => expect(props.onMarkAllRead).toHaveBeenCalledTimes(1));

  const read = { ...waiting, updates: waiting.updates.map((each) => ({ ...each, unread: 0 })), updatesSinceYouLeft: 0 };
  rerender(<WaitingOnYou {...props} waiting={read} />);
  expect(screen.queryByRole("button", { name: "Mark all read" })).toBeNull();
});

// fails if: nothing needing the person hides the updates, or a failed reading offers no retry
it("says nothing needs the person, still with the updates, and offers to try again after a failure", () => {
  const calm = { ...waiting, approvals: [], agentsWaiting: [], failures: [], mentions: [], needsYou: 0 };
  const { props, rerender } = renderWaiting({ waiting: calm });
  expect(screen.getByText("Nothing needs you. You're all caught up.")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Updates" })).toBeTruthy();

  rerender(<WaitingOnYou {...props} waiting="failed" />);
  expect(screen.getByRole("alert").textContent).toContain("Couldn't load what's waiting on you.");
  fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
  expect(props.onRetry).toHaveBeenCalledTimes(1);
});

it.each([
  [new Date(2026, 10, 13, 10, 4), "expires in 4 min"],
  [new Date(2026, 10, 13, 12, 0), "expires in 2 h"],
  [new Date(2026, 10, 13, 9, 59), "expired"],
])("an approval expiring at %s reads %s", (when, expected) => {
  expect(expiryOf(when.toISOString(), NOW)).toBe(expected);
});

// fails if: a step of the story keeps its Markdown or runs past its first words
it("tells a story as names and the first words of each step, as plain text", () => {
  expect(storyLine([{ name: "Lia", text: "**Redid** the chart" }])).toBe("Lia: Redid the chart");
  expect(storyLine([{ name: "Lia", text: "one two three four five six seven" }])).toBe(
    "Lia: one two three four five six…",
  );
});
