import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #666: the header of an agent's reply, as Dust has it (journeys/dust/05): its time and "Completed in N s", which opens
// the steps of its run: the actions it asked for, the sources it cites, how many steps, and, for an Owner, the run.

const ANA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ana Souza",
  email: "ana@example.com",
  photoVersion: null,
};
const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const AGENT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const APPROVAL = "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const SOURCE = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a3a1";
const AT = "2026-10-26T14:02:00.000Z";
const REPLIED = "2026-10-26T14:02:12.000Z";
const envelope = (seq: number, createdAt = AT) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
  createdAt,
});
const EVENTS = [
  {
    ...envelope(1),
    type: "message.posted",
    author: { type: "user", id: ANA.id },
    payload: { text: "@Atlas file the bug", mentions: [{ type: "agent", id: AGENT }] },
  },
  {
    ...envelope(2),
    type: "approval.requested",
    author: { type: "agent", id: AGENT },
    payload: {
      approvalId: APPROVAL,
      runId: RUN,
      requestedBy: ANA.id,
      toolId: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2",
      toolName: "Linear",
      operation: "create_issue",
      args: { title: "Checkout fails" },
      expiresAt: "2026-10-27T14:02:00.000Z",
    },
  },
  {
    ...envelope(3),
    type: "approval.approved",
    author: { type: "user", id: ANA.id },
    payload: { approvalId: APPROVAL, runId: RUN },
  },
  {
    ...envelope(4),
    type: "action.finished",
    author: { type: "system" },
    payload: { approvalId: APPROVAL, runId: RUN, status: "executed" },
  },
  {
    ...envelope(5, REPLIED),
    type: "message.posted",
    author: { type: "agent", id: AGENT },
    payload: {
      text: "Filed it, as the plan says :cite[1].",
      replyToSeq: 1,
      citations: [
        {
          number: 1,
          sourceKind: "notion",
          title: "Launch plan",
          snippet: "We ship on Friday.",
          documentId: "page-launch-plan",
          dataSourceId: SOURCE,
          sourceUrl: null,
        },
      ],
    },
  },
];

// #667: the run's calls, as recorded: a search, a read of Linear, and the write that asked the Room for approval.
const CALLS = [
  { kind: "search", toolName: null, operation: null, outcome: "found" },
  { kind: "operation", toolName: "Linear", operation: "list_issues", outcome: "ok" },
  { kind: "operation", toolName: "Linear", operation: "create_issue", outcome: "needs_approval" },
];

function setup(
  canSeeRun: boolean,
  replies = [{ seq: 5, runId: RUN, durationMs: 12_000, steps: 3, canSeeRun, toolCalls: CALLS }],
) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM}/events`]: { status: 200, body: { events: EVENTS, lastSeq: 5 } },
    [`/api/rooms/${ROOM}/replies?seqs=5`]: { status: 200, body: { replies } },
    [`/api/rooms/${ROOM}/citations?seqs=5`]: { status: 200, body: { messages: [] } },
  });
  const opened: string[] = [];
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={{
        id: ROOM,
        name: "launch-plan",
        createdAt: AT,
        members: [{ userId: ANA.id, name: ANA.name, role: "member" }],
        agents: [{ agentId: AGENT, name: "Atlas", archived: false }],
      }}
      workspaceName="Acme"
      user={ANA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      onOpenRun={(runId) => opened.push(runId)}
    />,
  );
  return opened;
}

const reply = () =>
  waitFor(() => {
    const article = document.querySelector<HTMLElement>('article[data-actor="agent"]');
    if (!article) throw new Error("no reply yet");
    return article;
  });

// fails if: the reply leaves out its time or its duration, or shows its steps before they are asked for
it("an agent's reply shows its time and Completed in N s, with its steps folded", async () => {
  setup(false);
  const article = await reply();

  expect(within(article).getByText(/:/, { selector: "time" })).toHaveAttribute("datetime", REPLIED);
  const toggle = await within(article).findByRole("button", { name: "Completed in 12 s" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(within(article).queryByRole("list", { name: "Steps" })).toBeNull();
});

// fails if: the steps leave out a search or a read of the run (#667), the action it asked for or the sources it cites,
// list the write twice, or a member is led to Runs
it("the steps list the run's calls, its actions, its sources and how many steps, and lead a member nowhere else", async () => {
  const opened = setup(false);
  const article = await reply();

  fireEvent.click(await within(article).findByRole("button", { name: "Completed in 12 s" }));

  const steps = within(article).getByRole("list", { name: "Steps" });
  expect(
    within(steps)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "Searched the Library",
    "Linear · list_issues",
    "Linear · create_issue · Done",
    "Searched Launch plan",
    "3 steps",
  ]);
  expect(within(article).queryByRole("link", { name: "See the run in Runs" })).toBeNull();
  expect(opened).toEqual([]);
});

// fails if: an Owner cannot reach the run in Manage → Runs from its steps
it("an Owner reaches the run in Runs from its steps", async () => {
  const opened = setup(true);
  const article = await reply();
  fireEvent.click(await within(article).findByRole("button", { name: "Completed in 12 s" }));

  const link = within(article).getByRole("link", { name: "See the run in Runs" });
  expect(link).toHaveAttribute("href", `/manage/runs/${RUN}`);
  fireEvent.click(link);

  expect(opened).toEqual([RUN]);
});

// fails if: a reply whose run the API did not give shows a duration it does not have
it("a reply without its run's reading shows its time, and no Completed in", async () => {
  setup(false, []);
  const article = await reply();

  expect(within(article).getByText(/:/, { selector: "time" })).toHaveAttribute("datetime", REPLIED);
  expect(within(article).queryByRole("button", { name: /^Completed in/ })).toBeNull();
});

// fails if: "Completed in N s" does not say which list it shows (#687)
it("Completed in N s controls the list of steps it shows", async () => {
  setup(false);
  const article = await reply();
  const toggle = await within(article).findByRole("button", { name: "Completed in 12 s" });
  expect(toggle).not.toHaveAttribute("aria-controls");

  fireEvent.click(toggle);

  expect(toggle).toHaveAttribute("aria-controls", within(article).getByRole("list", { name: "Steps" }).id);
});

// fails if: Sources returns to the run's earlier expansion control instead of the source trigger
it.each(["Close Sources", "View answer"])("%s returns to N sources on an answer with a Run", async (action) => {
  setup(false);
  const article = await reply();
  await within(article).findByRole("button", { name: "Completed in 12 s" });
  const trigger = within(article).getByRole("button", { name: "1 source" });
  trigger.focus();
  fireEvent.click(trigger);
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  fireEvent.click(screen.getByRole("button", { name: action }));
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(screen.queryByRole("complementary", { name: "Sources" })).toBeNull();
  if (action === "View answer") expect(scroll).toHaveBeenCalledWith({ block: "center" });
  else expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
  scroll.mockClear();
  fireEvent.click(trigger);
  expect(scroll).not.toHaveBeenCalled();
  scroll.mockRestore();
});

// fails if: returning focus races the browser's asynchronous reveal of a skipped conversation line
it("View answer waits for the browser to reveal the answer before focusing its source trigger", async () => {
  setup(false);
  const article = await reply();
  const trigger = within(article).getByRole("button", { name: "1 source" });
  fireEvent.click(trigger);
  const reveal = Promise.withResolvers<void>();
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => reveal.promise);
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole("button", { name: "View answer" }));
    act(() => vi.advanceTimersByTime(32));
    expect(trigger).not.toHaveFocus();
    await act(async () => reveal.resolve());
    expect(trigger).toHaveFocus();
  } finally {
    vi.useRealTimers();
    scroll.mockRestore();
  }
});
