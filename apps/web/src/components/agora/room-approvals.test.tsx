import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

afterEach(() => vi.useRealTimers());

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
const AT = "2026-10-26T14:02:00.000Z";
const decisionPath = `POST /api/rooms/${ROOM}/approvals/${APPROVAL}/decision`;
const envelope = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
  createdAt: AT,
});
const requested = {
  ...envelope(1),
  type: "approval.requested",
  author: { type: "agent", id: AGENT },
  payload: {
    approvalId: APPROVAL,
    runId: RUN,
    requestedBy: ANA.id,
    toolId: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2",
    toolName: "Linear",
    operation: "create_issue",
    args: {
      team: "Product",
      title: "Checkout fails on Safari",
      priority: 2,
      labels: ["launch", "onboarding"],
      details: "Exact arguments\n".repeat(12),
    },
    expiresAt: "2026-10-27T14:02:00.000Z",
  },
};
function setup({
  reader = false,
  reply = Promise.resolve({ status: 204, body: null }),
  routes = {},
}: {
  reader?: boolean;
  reply?: Promise<{ status: number; body: unknown }>;
  routes?: Parameters<typeof fakeApiFetch>[0];
} = {}) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM}/events`]: { status: 200, body: { events: [requested], lastSeq: 1 } },
    [decisionPath]: reply,
    [`/api/rooms/${ROOM}/events?after=1`]: { status: 200, body: { events: [], lastSeq: 1 } },
    ...routes,
  });
  const live = fakeRealtime();
  const view = render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={{
        id: ROOM,
        name: "launch-plan",
        createdAt: AT,
        members: reader ? [] : [{ userId: ANA.id, name: ANA.name, role: "member" }],
        agents: [{ agentId: AGENT, name: "Atlas", archived: false }],
      }}
      workspaceName="Acme"
      user={ANA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return { api, live, ...view };
}

// fails if: any argument is omitted, associated with the wrong name, truncated, or reformatted; launch pack: or its
// label is not in words with the exact name kept
it("every argument is shown under a readable label, with its exact name and complete value", async () => {
  setup();
  await screen.findByText("create_issue");
  const card = screen.getByRole("article", { name: "Atlas approval request" });
  const terms = within(card).getAllByRole("term");
  expect(terms.map((term) => term.textContent)).toEqual(["Team", "Title", "Priority", "Labels", "Details"]);
  expect(terms.map((term) => term.getAttribute("title"))).toEqual(["team", "title", "priority", "labels", "details"]);
  const values = terms.map((term) => term.nextElementSibling?.firstElementChild?.textContent);
  expect(values).toEqual([
    "Product",
    "Checkout fails on Safari",
    "2",
    '["launch","onboarding"]',
    "Exact arguments\nExact arguments\nExact arguments\nExact arguments\nExact arguments\nExact arguments\nExact arguments\nExact arguments\nExact arguments\nExact arguments\nExact arguments\nExact arguments\n",
  ]);
  fireEvent.click(within(card).getByRole("button", { name: "Show all" }));
  expect(terms.map((term) => term.nextElementSibling?.firstElementChild?.textContent)).toEqual(values);
});

// fails if: the pending card omits the relative deadline or assumes every request has 24 hours left
it.each([
  ["2026-10-26T14:02:00.000Z", "Expires in 24 h · Oct 27 at 2:02 PM"],
  // Launch pack: in the last hour, the countdown goes to the second.
  ["2026-10-27T13:42:00.000Z", "Expires in 20 min 00 s · Oct 27 at 2:02 PM"],
])("the pending request shows its remaining time at %s", async (now, expected) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  vi.stubEnv("TZ", "UTC");
  setup();
  await screen.findByText("create_issue");
  const card = screen.getByRole("article", { name: "Atlas approval request" });
  expect(within(card).getByRole("status")).toHaveTextContent(expected);
});

// fails if: a pending approval's deadline loses the year when it crosses New Year
it("a pending request expiring next year includes the year in its deadline", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 31, 23, 30) });
  setup({
    routes: {
      [`/api/rooms/${ROOM}/events`]: {
        status: 200,
        body: {
          events: [
            {
              ...requested,
              createdAt: new Date(2026, 11, 31, 23, 30).toISOString(),
              payload: { ...requested.payload, expiresAt: new Date(2027, 0, 1, 0, 30).toISOString() },
            },
          ],
          lastSeq: 1,
        },
      },
    },
  });

  const card = await screen.findByRole("article", { name: "Atlas approval request" });
  expect(within(card).getByRole("status")).toHaveTextContent("Expires in 60 min 00 s · Jan 1, 2027 at 12:30 AM");
});

// fails if: the request is hidden, any argument is omitted or reformatted, or two clicks send two decisions
it("an active member sees the exact arguments and two clicks approve only once", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = setup({ reply: held.promise });
  expect(await screen.findByText("create_issue")).toBeVisible();
  expect(screen.getByText("Atlas")).toBeVisible();
  expect(screen.getByText(/Asked by Ana Souza/)).toBeVisible();
  expect(screen.getByText('["launch","onboarding"]')).toBeVisible();
  expect(screen.getByText("2")).toBeVisible();
  const toggle = screen.getByRole("button", { name: "Show all" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(toggle);
  expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
  const approve = screen.getByRole("button", { name: "Approve" });
  fireEvent.click(approve);
  fireEvent.click(approve);
  await waitFor(() => expect(api.requests.filter((call) => call === decisionPath)).toHaveLength(1));
  expect(api.bodies).toEqual([{ decision: "approve", eventId: expect.stringMatching(/^[0-9a-f-]{36}$/) }]);
  expect(screen.getByRole("button", { name: "Decline" })).toBeDisabled();
  await act(async () => held.resolve({ status: 204, body: null }));
});

// fails if: approval and action events do not update the original card live, or expose another run's state
it("the request changes in place from approved to running and done without exposing a Tool result", async () => {
  const { live } = setup();
  await screen.findByRole("button", { name: "Approve" });
  await waitFor(() => expect(live.opened).toHaveLength(1));
  const card = screen.getByRole("article", { name: "Atlas approval request" });
  await act(async () =>
    live.latest().emit("room.event", {
      roomId: ROOM,
      event: {
        ...envelope(2),
        type: "approval.approved",
        author: { type: "user", id: ANA.id },
        payload: { approvalId: APPROVAL, runId: RUN },
      },
    }),
  );
  expect(card).toHaveAttribute("data-state", "approved");
  expect(within(card).getByText(/Approved by Ana Souza/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  await act(async () =>
    live.latest().emit("room.event", {
      roomId: ROOM,
      event: {
        ...envelope(3),
        type: "run.state_changed",
        author: { type: "system" },
        payload: { runId: RUN, agentId: AGENT, triggerSeq: 1, status: "working" },
      },
    }),
  );
  expect(card).toHaveAttribute("data-state", "running");
  await act(async () =>
    live.latest().emit("room.event", {
      roomId: ROOM,
      event: {
        ...envelope(4),
        type: "action.finished",
        author: { type: "system" },
        payload: { approvalId: APPROVAL, runId: RUN, status: "executed" },
      },
    }),
  );
  expect(card).toHaveAttribute("data-state", "done");
  expect(screen.getAllByRole("article", { name: "Atlas approval request" })).toHaveLength(1);
  expect(within(card).getByText(/done in Linear/)).toBeVisible();
});

const problem = (code: string) => ({
  status: 409,
  body: { type: "about:blank", title: "Decision refused", status: 409, code, detail: "Server detail" },
});
// fails if: an expired decision remains pending or shows a success, instead of the personal late-approval note
it("a late approval shows Expired and the personal note, and synchronizes the log", async () => {
  const expired = {
    ...envelope(2),
    type: "approval.expired",
    author: { type: "system" },
    payload: { approvalId: APPROVAL, runId: RUN },
  };
  const { api } = setup({
    reply: Promise.resolve(problem("approval_expired")),
    routes: { [`/api/rooms/${ROOM}/events?after=1`]: { status: 200, body: { events: [expired], lastSeq: 2 } } },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
  expect(
    await screen.findByText("Your approval arrived after the request expired, so it wasn't used. Nothing was done."),
  ).toBeVisible();
  expect(screen.getByText("Expired")).toBeVisible();
  expect(within(screen.getByRole("alert")).getByRole("img", { name: "Warning" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM}/events?after=1`));
});

// fails if: the local late-decision state hides the stopped outcome subsequently received from the Room
it("a stop received after a late approval still shows who stopped the agent", async () => {
  const expired = {
    ...envelope(2),
    type: "approval.expired",
    author: { type: "system" },
    payload: { approvalId: APPROVAL, runId: RUN },
  };
  const { live } = setup({
    reply: Promise.resolve(problem("approval_expired")),
    routes: {
      [`/api/rooms/${ROOM}/events?after=1`]: { status: 200, body: { events: [expired], lastSeq: 2 } },
      [`/api/rooms/${ROOM}/runs/attention`]: { status: 200, body: { runs: [] } },
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
  await screen.findByText("Expired");
  await waitFor(() => expect(live.opened).toHaveLength(1));
  await act(async () =>
    live.latest().emit("room.event", {
      roomId: ROOM,
      event: {
        ...envelope(3),
        type: "run.state_changed",
        author: { type: "system" },
        payload: {
          runId: RUN,
          agentId: AGENT,
          triggerSeq: 1,
          status: "cancelled",
          requestedBy: ANA.id,
          reason: "stopped",
          stoppedBy: ANA.id,
          actions: [],
        },
      },
    }),
  );
  expect(screen.getByRole("article", { name: "Atlas approval request" })).toHaveAttribute("data-state", "notNeeded");
  expect(screen.getByText("Not needed: Ana Souza stopped Atlas.")).toBeVisible();
});

// fails if: an Owner reading without membership can approve, or loses any of the request's arguments
it("an Owner reading sees the whole request with no decision buttons", async () => {
  const { api } = setup({ reader: true });
  expect(await screen.findByText("create_issue")).toBeVisible();
  expect(screen.getByText("Checkout fails on Safari")).toBeVisible();
  expect(screen.getByText("Members of the Room approve or decline. Join to decide.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
  expect(api.requests).not.toContain(decisionPath);
});

// fails if: retries change the eventId or silently change a decision whose answer was lost
it("a failed send keeps the same decision and eventId when retried", async () => {
  const { api } = setup({
    routes: {
      [decisionPath]: [new TypeError("Network lost"), { status: 204, body: null }],
      [`/api/rooms/${ROOM}/events?after=1`]: { status: 200, body: { events: [], lastSeq: 1 } },
    },
  });
  // Launch pack: Decline first asks why, optionally; declining without a reason sends none.
  fireEvent.click(await screen.findByRole("button", { name: "Decline" }));
  fireEvent.click(await screen.findByRole("button", { name: "Decline" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't send the decision.");
  expect(screen.getByRole("button", { name: "Decline" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(api.bodies).toHaveLength(2));
  expect(api.bodies[0]).toEqual({ decision: "decline", eventId: expect.any(String) });
  expect(api.bodies[1]).toEqual(api.bodies[0]);
});

// fails if: another person's decision leaves stale Approve buttons or shows a personal late-approval note
it("approval_not_pending reads the already decided card without a personal error", async () => {
  const declined = {
    ...envelope(2),
    type: "approval.declined",
    author: { type: "user", id: ANA.id },
    payload: { approvalId: APPROVAL, runId: RUN },
  };
  setup({
    reply: Promise.resolve(problem("approval_not_pending")),
    routes: { [`/api/rooms/${ROOM}/events?after=1`]: { status: 200, body: { events: [declined], lastSeq: 2 } } },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
  expect(await screen.findByText("Declined")).toBeVisible();
  expect(screen.getByText(/Declined by Ana Souza/)).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

// fails if: one of the terminal outcomes stays hidden or the Tool result is rendered instead of its state
it.each([
  ["executed", "Done", "done in Linear"],
  ["failed", "Failed", "Linear returned an error, so nothing was done"],
  ["interrupted", "Interrupted", "may or may not have happened in Linear"],
  ["not_allowed", "Not allowed", "No longer allowed in this Room"],
])("action.finished %s updates the original card to %s", async (status, label, text) => {
  const { live } = setup();
  await screen.findByText("create_issue");
  await waitFor(() => expect(live.opened).toHaveLength(1));
  await act(async () =>
    live.latest().emit("room.event", {
      roomId: ROOM,
      event: {
        ...envelope(2),
        type: "approval.approved",
        author: { type: "user", id: ANA.id },
        payload: { approvalId: APPROVAL, runId: RUN },
      },
    }),
  );
  await act(async () =>
    live.latest().emit("room.event", {
      roomId: ROOM,
      event: {
        ...envelope(3),
        type: "action.finished",
        author: { type: "system" },
        payload: { approvalId: APPROVAL, runId: RUN, status },
      },
    }),
  );
  expect(screen.getByText(label)).toBeVisible();
  expect(screen.getByText(new RegExp(text))).toBeVisible();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

// fails if: an interruption after the Tool was called does not tell the Room to check the service, or one before it
// says it may have happened (#493)
it.each([
  [true, "Approved by Ana Souza at 2:02 PM · interrupted after it was called, so check whether it happened in Linear"],
  [false, "Approved by Ana Souza at 2:02 PM · interrupted before it was called, so nothing was done in Linear"],
])("an interruption whose Tool call is known (%s) says what to do about it", async (toolCalled, text) => {
  vi.stubEnv("TZ", "UTC");
  const { live } = setup();
  await screen.findByText("create_issue");
  await waitFor(() => expect(live.opened).toHaveLength(1));
  for (const event of [
    {
      ...envelope(2),
      type: "approval.approved",
      author: { type: "user", id: ANA.id },
      payload: { approvalId: APPROVAL, runId: RUN },
    },
    {
      ...envelope(3),
      type: "action.finished",
      author: { type: "system" },
      payload: { approvalId: APPROVAL, runId: RUN, status: "interrupted", toolCalled },
    },
  ]) {
    await act(async () => live.latest().emit("room.event", { roomId: ROOM, event }));
  }

  const card = screen.getByRole("article", { name: "Atlas approval request" });
  expect(within(card).getByRole("status")).toHaveTextContent(text);
  vi.unstubAllEnvs();
});

// fails if: an expiry from the stream needs a click or reload, or wrongly shows the personal late-approval note
it("an expiry received live is shared without the personal late-approval note", async () => {
  vi.stubEnv("TZ", "UTC");
  const { live } = setup();
  await screen.findByText("create_issue");
  await waitFor(() => expect(live.opened).toHaveLength(1));
  await act(async () =>
    live.latest().emit("room.event", {
      roomId: ROOM,
      event: {
        ...envelope(2),
        type: "approval.expired",
        author: { type: "system" },
        payload: { approvalId: APPROVAL, runId: RUN },
      },
    }),
  );
  expect(screen.getByText("Expired")).toBeVisible();
  expect(within(screen.getByRole("article", { name: "Atlas approval request" })).getByRole("status")).toHaveTextContent(
    "Expired on Oct 27 at 2:02 PM · no one decided in 24 h",
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

// fails if: the real stop sequence (#514: cancel the approval, then end the run) leaves Expired or omits who stopped
it("a stopped run cancels its approval before ending and shows who stopped the agent", async () => {
  const { live } = setup({ routes: { [`/api/rooms/${ROOM}/runs/attention`]: { status: 200, body: { runs: [] } } } });
  await screen.findByText("create_issue");
  await waitFor(() => expect(live.opened).toHaveLength(1));
  await act(async () =>
    live.latest().emit("room.event", {
      roomId: ROOM,
      event: {
        ...envelope(2),
        type: "approval.cancelled",
        author: { type: "system" },
        payload: { approvalId: APPROVAL, runId: RUN, stoppedBy: ANA.id },
      },
    }),
  );
  const card = screen.getByRole("article", { name: "Atlas approval request" });
  expect(within(card).getByText("Not needed")).toBeVisible();
  expect(within(card).getByRole("status")).toHaveTextContent("Not needed: Ana Souza stopped Atlas.");
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  await act(async () =>
    live.latest().emit("room.event", {
      roomId: ROOM,
      event: {
        ...envelope(3),
        type: "run.state_changed",
        author: { type: "system" },
        payload: {
          runId: RUN,
          agentId: AGENT,
          triggerSeq: 1,
          status: "cancelled",
          requestedBy: ANA.id,
          reason: "stopped",
          stoppedBy: ANA.id,
          actions: [],
        },
      },
    }),
  );
  expect(card).toHaveAttribute("data-state", "notNeeded");
  expect(within(card).getByRole("status")).toHaveTextContent("Not needed: Ana Souza stopped Atlas.");
});

// fails if: an expiry emitted before the run stops masks the real stop outcome
it("an expired approval followed by the stopped run shows Not needed with the person who stopped it", async () => {
  const { live } = setup({ routes: { [`/api/rooms/${ROOM}/runs/attention`]: { status: 200, body: { runs: [] } } } });
  await screen.findByText("create_issue");
  await waitFor(() => expect(live.opened).toHaveLength(1));
  await act(async () =>
    live.latest().emit("room.event", {
      roomId: ROOM,
      event: {
        ...envelope(2),
        type: "approval.expired",
        author: { type: "system" },
        payload: { approvalId: APPROVAL, runId: RUN },
      },
    }),
  );
  expect(screen.getByText("Expired")).toBeVisible();
  await act(async () =>
    live.latest().emit("room.event", {
      roomId: ROOM,
      event: {
        ...envelope(3),
        type: "run.state_changed",
        author: { type: "system" },
        payload: {
          runId: RUN,
          agentId: AGENT,
          triggerSeq: 1,
          status: "cancelled",
          requestedBy: ANA.id,
          reason: "stopped",
          stoppedBy: ANA.id,
          actions: [],
        },
      },
    }),
  );
  const card = screen.getByRole("article", { name: "Atlas approval request" });
  expect(card).toHaveAttribute("data-state", "notNeeded");
  expect(within(card).getByRole("status")).toHaveTextContent("Not needed: Ana Souza stopped Atlas.");
});

// fails if: a decision on a different approval in the same run updates this request
it("an event of another approval leaves this request pending", async () => {
  const { live } = setup();
  await screen.findByText("create_issue");
  await waitFor(() => expect(live.opened).toHaveLength(1));
  await act(async () =>
    live.latest().emit("room.event", {
      roomId: ROOM,
      event: {
        ...envelope(2),
        type: "approval.declined",
        author: { type: "user", id: ANA.id },
        payload: { approvalId: "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f3", runId: RUN },
      },
    }),
  );
  expect(screen.getByText("Awaiting approval")).toBeVisible();
  expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
});

// fails if: the account label received through the real contract is omitted from the card
it("the approval card shows the public Tool account exactly as received", async () => {
  setup({
    routes: {
      [`/api/rooms/${ROOM}/events`]: {
        status: 200,
        body: {
          events: [{ ...requested, payload: { ...requested.payload, toolAccountName: "agora-bot@acme.com" } }],
          lastSeq: 1,
        },
      },
    },
  });
  const account = await screen.findByText("as agora-bot@acme.com");
  expect(
    within(screen.getByRole("article", { name: "Atlas approval request" })).getByText("as agora-bot@acme.com"),
  ).toBe(account);
});

// fails if: a write with someone's own account offers Approve and Decline to another member, or hides them from its
// owner (#693, D2, ADR-0078)
it.each([
  { name: "another member's", owner: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5", decides: false },
  { name: "the viewer's own", owner: ANA.id, decides: true },
])("a write with $name account shows the decision only to its owner", async ({ owner, decides }) => {
  const own = { ...requested, payload: { ...requested.payload, accountOwner: owner } };
  setup({ routes: { [`/api/rooms/${ROOM}/events`]: { status: 200, body: { events: [own], lastSeq: 1 } } } });
  await screen.findByText("create_issue");
  const card = screen.getByRole("article", { name: "Atlas approval request" });

  expect(within(card).queryByRole("button", { name: "Approve" }) !== null).toBe(decides);
  expect(within(card).queryByRole("button", { name: "Decline" }) !== null).toBe(decides);
  expect(within(card).queryByText(/only they approve or decline it/) !== null).toBe(!decides);
});

// fails if (#1401): a write with a person's own account names on the card another account than the one that acts,
// such as the Owner's that connected the personal Tool
it.each([
  { name: "another member's", owner: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5", label: "as someone's own account" },
  { name: "the viewer's own", owner: ANA.id, label: "as your own account" },
])("a write with $name account names that account on the card", async ({ owner, label }) => {
  const own = {
    ...requested,
    payload: { ...requested.payload, accountOwner: owner, toolAccountName: "owner-of-the-tool@acme.com" },
  };
  setup({ routes: { [`/api/rooms/${ROOM}/events`]: { status: 200, body: { events: [own], lastSeq: 1 } } } });
  await screen.findByText("create_issue");
  const card = screen.getByRole("article", { name: "Atlas approval request" });

  expect(within(card).getByText(label)).toBeVisible();
  expect(within(card).queryByText("as owner-of-the-tool@acme.com")).toBeNull();
});
