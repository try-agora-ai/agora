import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #20: a run that stopped at a limit or failed posts nothing; the Room shows a line of it, for everyone, until who
// asked or an admin dismisses it (pen.dev Conversation / Working line, State=Stopped|Failed, #176). #233 (founder's
// decision of 2026-10-17): the line reads "Atlas couldn't respond", without the technical reason, and offers Try
// again to the same people who may dismiss it.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5",
  name: "Bea Ortiz",
  email: "bea@example.com",
  photoVersion: null,
};
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "General",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA.id, name: BEA.name, role: "member" as const },
  ],
  agents: [{ agentId: ATLAS, name: "Atlas", archived: false }],
};

const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const at = "2026-10-02T10:00:00.000Z";
const request = {
  seq: 1,
  eventId: eventId(1),
  type: "message.posted",
  author: { type: "user", id: BEA.id },
  payload: { text: "O Atlas pode resumir os riscos?" },
  createdAt: at,
};
const failed = {
  seq: 2,
  eventId: eventId(2),
  type: "run.state_changed",
  author: { type: "system" },
  payload: {
    runId: RUN,
    agentId: ATLAS,
    triggerSeq: 1,
    status: "failed",
    requestedBy: BEA.id,
  },
  createdAt: at,
};

function roomOf(
  viewer: typeof ADA,
  routes: Parameters<typeof fakeApiFetch>[0],
  links: {
    onOpenRun?: (runId: string) => void;
    onEditAgent?: (agentId: string) => void;
    onOpenBilling?: () => void;
  } = {},
) {
  const api = fakeApiFetch(routes);
  const realtime = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={realtime.realtime}
      room={ROOM}
      workspaceName="Acme"
      user={viewer}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      onRenamed={() => undefined}
      {...links}
    />,
  );
  return { ...api, live: realtime };
}

const noticeLine = () => screen.findByRole("status", { name: "Atlas needs attention" });

// fails if: a failed run shows nothing in the Room, shows why it failed, reads in the conversation's language instead
// of English, does not offer who asked to try again, or keeps its line once who asked dismissed it
it("who asked sees that Atlas couldn't respond, with Try again and Dismiss, and dismisses it", async () => {
  const api = roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: { runs: [{ ...failed.payload, canDismiss: true, canRetry: true, canSeeRun: false, canEditAgent: false }] },
    },
    [`POST /api/rooms/${ROOM_ID}/runs/${RUN}/dismiss`]: { status: 204, body: null },
  });

  const line = await noticeLine();

  expect(line).toHaveTextContent(/^Atlas couldn't respondTry againDismiss$/);
  expect(within(line).getByRole("button", { name: "Try again" })).toBeVisible();
  fireEvent.click(within(line).getByRole("button", { name: "Dismiss" }));
  await waitFor(() => expect(screen.queryByRole("status", { name: "Atlas needs attention" })).toBeNull());
  expect(api.requests).toContain(`POST /api/rooms/${ROOM_ID}/runs/${RUN}/dismiss`);
  expect(api.bodies).toEqual([expect.objectContaining({ eventId: expect.any(String) })]);
});

// fails if: a Run stopped for lack of credits reads "couldn't respond" with a sentence of a limit of its own, instead of
// saying the workspace is out of credits (ADR-0151)
it("a Run stopped for lack of credits says the workspace is out of credits, with Try again and Dismiss", async () => {
  const refused = {
    ...failed,
    payload: {
      runId: RUN,
      agentId: ATLAS,
      triggerSeq: 1,
      status: "limit_reached",
      reason: "credit_limit",
      requestedBy: BEA.id,
    },
  };
  roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, refused], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: {
        runs: [{ ...refused.payload, canDismiss: true, canRetry: true, canSeeRun: false, canEditAgent: false }],
      },
    },
  });

  const line = await noticeLine();

  expect(line).toHaveTextContent(/^Atlas can't start: this workspace is out of creditsTry againDismiss$/);
});

// fails if: who manages billing is not led from a Run out of credits to Manage → Billing, or a line of another limit
// leads there (#1340)
it("a Run out of credits leads who manages billing to Billing, and no other line does", async () => {
  const refused = {
    ...failed,
    payload: {
      runId: RUN,
      agentId: ATLAS,
      triggerSeq: 1,
      status: "limit_reached",
      reason: "credit_limit",
      requestedBy: BEA.id,
    },
  };
  const opened: string[] = [];
  roomOf(
    BEA,
    {
      [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, refused], lastSeq: 2 } },
      [`/api/rooms/${ROOM_ID}/runs/attention`]: {
        status: 200,
        body: {
          runs: [{ ...refused.payload, canDismiss: true, canRetry: false, canSeeRun: false, canEditAgent: false }],
        },
      },
    },
    { onOpenBilling: () => opened.push("billing") },
  );

  const link = within(await noticeLine()).getByRole("link", { name: "Go to Billing" });

  expect(link).toHaveAttribute("href", "/manage/billing");
  fireEvent.click(link);
  expect(opened).toEqual(["billing"]);
});

// fails if: a line of a Run that did not run out of credits offers the way to Billing
it("a Run that failed for another reason does not lead to Billing", async () => {
  roomOf(
    BEA,
    {
      [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed], lastSeq: 2 } },
      [`/api/rooms/${ROOM_ID}/runs/attention`]: {
        status: 200,
        body: {
          runs: [{ ...failed.payload, canDismiss: true, canRetry: false, canSeeRun: false, canEditAgent: false }],
        },
      },
    },
    { onOpenBilling: () => undefined },
  );

  expect(within(await noticeLine()).queryByRole("link", { name: "Go to Billing" })).toBeNull();
});

// fails if: a run that stopped at a limit does not say, under "couldn't respond", the founder's sentence for that
// limit (#233, approved on 2026-10-17 after the research on Dust), or says it in other words
it.each([
  { reason: "cost_limit", sentence: "This message used too many resources." },
  { reason: "step_limit", sentence: "Too many steps, try narrowing down the question." },
  { reason: "active_time_limit", sentence: "It took too long." },
])(
  "a run that stopped at its $reason reads that Atlas couldn't respond, and why in the Room's words",
  async ({ reason, sentence }) => {
    const stopped = {
      ...failed,
      payload: { runId: RUN, agentId: ATLAS, triggerSeq: 1, status: "limit_reached", reason, requestedBy: BEA.id },
    };
    roomOf(BEA, {
      [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, stopped], lastSeq: 2 } },
      [`/api/rooms/${ROOM_ID}/runs/attention`]: {
        status: 200,
        body: {
          runs: [{ ...stopped.payload, canDismiss: true, canRetry: true, canSeeRun: false, canEditAgent: false }],
        },
      },
    });

    const line = await noticeLine();

    expect(line).toHaveTextContent(`Atlas couldn't respond${sentence}Try againDismiss`);
    expect(within(line).getByText(sentence)).toBeVisible();
  },
);

// fails if: a run that failed because Agora could not authenticate with the model's provider reads only "couldn't
// respond", as if the model failed (#1157), whether the Room learns it from its log or, for an older run, its list
it.each([
  { source: "the log", events: [request, { ...failed, payload: { ...failed.payload, cause: "provider_auth" } }] },
  { source: "the list", events: [request] },
])("a run Agora could not authenticate for, from $source, says so under couldn't respond", async ({ events }) => {
  roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events, lastSeq: events.length } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: {
        runs: [
          {
            ...failed.payload,
            cause: "provider_auth",
            canDismiss: true,
            canRetry: true,
            canSeeRun: false,
            canEditAgent: false,
          },
        ],
      },
    },
  });

  const line = await noticeLine();

  expect(line).toHaveTextContent(
    /^Atlas couldn't respondAgora could not authenticate with the model provider\.Try againDismiss$/,
  );
});

// fails if: a run that stopped before the page of the log the Room opened with is not shown, does not say the
// sentence of its limit, or a member who neither asked nor is an admin is offered to dismiss it or try it again
it("a run listed as stopped reads that Atlas couldn't respond, without Try again nor Dismiss for who may not", async () => {
  roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [], lastSeq: 40 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: {
        runs: [
          {
            runId: RUN,
            agentId: ATLAS,
            triggerSeq: 3,
            status: "limit_reached",
            reason: "step_limit",
            requestedBy: ADA.id,
            canDismiss: false,
            canRetry: false,
            canSeeRun: false,
            canEditAgent: false,
          },
        ],
      },
    },
  });

  const line = await noticeLine();

  expect(line).toHaveTextContent(/^Atlas couldn't respondToo many steps, try narrowing down the question\.$/);
  expect(within(line).queryByRole("button", { name: "Dismiss" })).toBeNull();
  expect(within(line).queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: a reader the API allows to dismiss and try again someone else's run is not offered either (#632)
it("an admin the API allows sees Dismiss and Try again on someone else's run", async () => {
  roomOf(ADA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: { runs: [{ ...failed.payload, canDismiss: true, canRetry: true, canSeeRun: false, canEditAgent: false }] },
    },
  });

  const line = await noticeLine();

  expect(within(line).getByRole("button", { name: "Dismiss" })).toBeVisible();
  expect(within(line).getByRole("button", { name: "Try again" })).toBeVisible();
});

// fails if: Try again does not ask the API for the run again, sends it twice for a double click, or leaves the line
// on screen once the new run is on its way (#233)
it("Try again asks the API once for the run again, and the line goes", async () => {
  const api = roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: { runs: [{ ...failed.payload, canDismiss: true, canRetry: true, canSeeRun: false, canEditAgent: false }] },
    },
    [`POST /api/rooms/${ROOM_ID}/runs/${RUN}/retry`]: {
      status: 201,
      body: { runId: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d9" },
    },
  });

  const button = within(await noticeLine()).getByRole("button", { name: "Try again" });
  fireEvent.click(button);
  fireEvent.click(button);

  await waitFor(() => expect(screen.queryByRole("status", { name: "Atlas needs attention" })).toBeNull());
  expect(api.requests.filter((call) => call.endsWith("/retry"))).toEqual([
    `POST /api/rooms/${ROOM_ID}/runs/${RUN}/retry`,
  ]);
});

// fails if: a refused Try again (the person lost the right to it) takes the line away with no run on its way
it("a Try again the API refuses puts the line back", async () => {
  roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: { runs: [{ ...failed.payload, canDismiss: true, canRetry: true, canSeeRun: false, canEditAgent: false }] },
    },
    [`POST /api/rooms/${ROOM_ID}/runs/${RUN}/retry`]: {
      status: 403,
      body: { type: "about:blank", title: "Forbidden", status: 403, code: "forbidden" },
    },
  });

  fireEvent.click(within(await noticeLine()).getByRole("button", { name: "Try again" }));

  expect(await noticeLine()).toBeVisible();
});

// fails if: a Dismiss or a Try again that fails puts the line back without a word (#485)
it.each([
  ["Dismiss", "dismiss", "Couldn't dismiss this. Try again in a moment."],
  ["Try again", "retry", "Couldn't try this again. Try again in a moment."],
])("%s that fails keeps the line and says it did not go through", async (button, path, says) => {
  roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: { runs: [{ ...failed.payload, canDismiss: true, canRetry: true, canSeeRun: false, canEditAgent: false }] },
    },
    [`POST /api/rooms/${ROOM_ID}/runs/${RUN}/${path}`]: {
      status: 500,
      body: { type: "about:blank", title: "Internal Server Error", status: 500, code: "internal" },
    },
  });

  fireEvent.click(within(await noticeLine()).getByRole("button", { name: button }));

  expect(await within(await noticeLine()).findByText(says)).toBeVisible();
});

// fails if: the run someone else launched again with Try again, which reaches the Room as its queued event, leaves
// the line of the run it repeats on screen
it("a run launched again in the log takes away the line of the run it repeats", async () => {
  const retried = {
    seq: 3,
    eventId: eventId(3),
    type: "run.state_changed",
    author: { type: "system" },
    payload: {
      runId: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d9",
      agentId: ATLAS,
      triggerSeq: 1,
      status: "queued",
      retryOf: RUN,
    },
    createdAt: at,
  };
  roomOf(ADA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed, retried], lastSeq: 3 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: { runs: [{ ...failed.payload, canDismiss: true, canRetry: true, canSeeRun: false, canEditAgent: false }] },
    },
  });

  expect(await screen.findByText("O Atlas pode resumir os riscos?")).toBeVisible();
  expect(screen.queryByRole("status", { name: "Atlas needs attention" })).toBeNull();
});

// fails if: a dismissal by someone else, which reaches the Room as an event of its log, leaves the line on screen,
// also when the list was read before it
it("a dismissal in the log takes the line away, even when the list still had the run", async () => {
  const dismissed = {
    seq: 3,
    eventId: eventId(3),
    type: "run.dismissed",
    author: { type: "user", id: BEA.id },
    payload: { runId: RUN, agentId: ATLAS },
    createdAt: at,
  };
  roomOf(ADA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed, dismissed], lastSeq: 3 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: { runs: [{ ...failed.payload, canDismiss: true, canRetry: true, canSeeRun: false, canEditAgent: false }] },
    },
  });

  expect(await screen.findByText("O Atlas pode resumir os riscos?")).toBeVisible();
  expect(screen.queryByRole("status", { name: "Atlas needs attention" })).toBeNull();
});

// fails if: a run cancelled before its agent wrote anything (#37) shows nothing in the Room, an empty message, or a
// line in the conversation's language instead of English; or one cancelled after writing, which posted its text with
// the notice, also gets a line
it("a run cancelled before writing anything shows its line in English, and one that posted its text shows none", async () => {
  const cancelled = (seq: number, runId: string, reason: "nothing_posted" | "partial_posted") => ({
    seq,
    eventId: eventId(seq),
    type: "run.state_changed",
    author: { type: "system" },
    payload: { runId, agentId: ATLAS, triggerSeq: 1, status: "cancelled", reason, requestedBy: BEA.id },
    createdAt: at,
  });
  const other = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
  roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: {
      status: 200,
      body: {
        events: [request, cancelled(2, RUN, "nothing_posted"), cancelled(3, other, "partial_posted")],
        lastSeq: 3,
      },
    },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: {
        runs: [
          {
            ...cancelled(2, RUN, "nothing_posted").payload,
            canDismiss: true,
            canRetry: false,
            canSeeRun: false,
            canEditAgent: false,
          },
        ],
      },
    },
  });

  const line = await noticeLine();

  expect(line).toHaveTextContent("Atlas was stopped before finishing · nothing was posted");
  expect(within(line).getByRole("button", { name: "Dismiss" })).toBeVisible();
  // #233: someone asked for it to stop, so it is not offered again.
  expect(within(line).queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.getAllByRole("status", { name: "Atlas needs attention" })).toHaveLength(1);
});

// fails if: the Room works out from the reader's role what they may do with a line instead of following the API (#632)
it("the line offers only what the API allows the reader, whatever their role", async () => {
  roomOf(ADA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: { runs: [{ ...failed.payload, canDismiss: true, canRetry: false, canSeeRun: false, canEditAgent: false }] },
    },
  });

  const line = await noticeLine();

  expect(within(line).getByRole("button", { name: "Dismiss" })).toBeVisible();
  expect(within(line).queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: a run that fails while the Room is open gets its buttons from the reader's role instead of asking the API
// what the reader may do with its line (#632)
it("a run that fails while the Room is open asks the API what the reader may do with its line", async () => {
  const api = roomOf(ADA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request], lastSeq: 1 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: [
      { status: 200, body: { runs: [] } },
      {
        status: 200,
        body: {
          runs: [{ ...failed.payload, canDismiss: false, canRetry: false, canSeeRun: false, canEditAgent: false }],
        },
      },
    ],
  });
  await screen.findByText("O Atlas pode resumir os riscos?");
  await waitFor(() => expect(api.live.opened).toHaveLength(1));

  await act(async () => api.live.latest().emit("room.event", { roomId: ROOM_ID, event: failed }));

  const line = await noticeLine();
  await waitFor(() =>
    expect(api.requests.filter((call) => call.endsWith("/runs/attention"))).toEqual([
      `GET /api/rooms/${ROOM_ID}/runs/attention`,
      `GET /api/rooms/${ROOM_ID}/runs/attention`,
    ]),
  );
  expect(within(line).queryByRole("button", { name: "Dismiss" })).toBeNull();
  expect(within(line).queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: opening a Room whose log already shows a line reads the list more than once, which slows the opening (#470)
it("opening a Room with a line in its log reads the list once", async () => {
  // The list answers after the log shows the line, as when the history comes first.
  const listed = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: listed.promise,
  });
  await noticeLine();

  listed.resolve({
    status: 200,
    body: { runs: [{ ...failed.payload, canDismiss: true, canRetry: true, canSeeRun: false, canEditAgent: false }] },
  });

  expect(await within(await noticeLine()).findByRole("button", { name: "Dismiss" })).toBeVisible();
  await act(async () => undefined);
  expect(api.requests.filter((call) => call.endsWith("/runs/attention"))).toEqual([
    `GET /api/rooms/${ROOM_ID}/runs/attention`,
  ]);
});

// fails if: the line of a failure does not lead who the API says may go to the run in Runs and to the agent's editor,
// leads someone else there, or says why it failed in the Room (#648, ADR-0040)
it.each([
  {
    who: "an Owner who manages the agent",
    canSeeRun: true,
    canEditAgent: true,
    links: ["See why in Runs", "Edit agent"],
  },
  { who: "who manages the agent and does not see Runs", canSeeRun: false, canEditAgent: true, links: ["Edit agent"] },
  { who: "a member", canSeeRun: false, canEditAgent: false, links: [] },
])("the line of a failure leads $who only where the API allows", async ({ canSeeRun, canEditAgent, links }) => {
  const opened: string[] = [];
  roomOf(
    ADA,
    {
      [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed], lastSeq: 2 } },
      [`/api/rooms/${ROOM_ID}/runs/attention`]: {
        status: 200,
        body: { runs: [{ ...failed.payload, canDismiss: false, canRetry: false, canSeeRun, canEditAgent }] },
      },
    },
    { onOpenRun: (runId) => opened.push(runId), onEditAgent: (agentId) => opened.push(agentId) },
  );

  const line = await noticeLine();
  await waitFor(() =>
    expect(
      within(line)
        .queryAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(links),
  );

  expect(line).toHaveTextContent(/^Atlas couldn't respond/);
  expect(line).not.toHaveTextContent(/refused|model|error/i);
  if (canSeeRun) {
    const see = within(line).getByRole("link", { name: "See why in Runs" });
    expect(see).toHaveAttribute("href", `/manage/runs/${RUN}`);
    fireEvent.click(see);
  }
  if (canEditAgent) {
    const edit = within(line).getByRole("link", { name: "Edit agent" });
    expect(edit).toHaveAttribute("href", `/library/agents/${ATLAS}/edit`);
    fireEvent.click(edit);
  }
  expect(opened).toEqual([...(canSeeRun ? [RUN] : []), ...(canEditAgent ? [ATLAS] : [])]);
});

// #1119: each line of a run that did not respond stays right after the message that asked for that run.
const SECOND_RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
const secondRequest = { ...request, seq: 3, eventId: eventId(3), payload: { text: "E os prazos?" } };
const secondFailed = {
  ...failed,
  seq: 4,
  eventId: eventId(4),
  payload: { ...failed.payload, runId: SECOND_RUN, triggerSeq: 3 },
};
const listedAs = (run: typeof failed.payload) => ({
  ...run,
  canDismiss: true,
  canRetry: true,
  canSeeRun: false,
  canEditAgent: false,
});

/** The messages and the lines of runs, as the conversation shows them from top to bottom. */
function timeline() {
  const items = [
    ...["O Atlas pode resumir os riscos?", "E os prazos?"].flatMap((text) =>
      screen.queryAllByText(text).map((node) => ({ label: text, node })),
    ),
    ...screen.queryAllByRole("status", { name: "Atlas needs attention" }).map((node) => ({ label: "notice", node })),
  ];
  return items
    .sort((a, b) => (a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    .map((item) => item.label);
}

// fails if: the line of the first run moves under the second message when a second run fails after it, so both
// lines read as answers to the last message
it("the line of each run that failed stays right after the message that asked for it as another one fails", async () => {
  const api = roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: [
      { status: 200, body: { runs: [listedAs(failed.payload)] } },
      { status: 200, body: { runs: [listedAs(failed.payload), listedAs(secondFailed.payload)] } },
    ],
  });
  await noticeLine();
  await waitFor(() => expect(api.live.opened).toHaveLength(1));
  expect(timeline()).toEqual(["O Atlas pode resumir os riscos?", "notice"]);

  await act(async () => api.live.latest().emit("room.event", { roomId: ROOM_ID, event: secondRequest }));
  await act(async () => api.live.latest().emit("room.event", { roomId: ROOM_ID, event: secondFailed }));

  await waitFor(() => expect(screen.getAllByRole("status", { name: "Atlas needs attention" })).toHaveLength(2));
  expect(timeline()).toEqual(["O Atlas pode resumir os riscos?", "notice", "E os prazos?", "notice"]);
});

// fails if: opening again a Room with two runs that failed shows both lines after the last message
it("opening a Room with two runs that failed shows each line right after the message that asked for it", async () => {
  roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: {
      status: 200,
      body: { events: [request, failed, secondRequest, secondFailed], lastSeq: 4 },
    },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: { runs: [listedAs(failed.payload), listedAs(secondFailed.payload)] },
    },
  });

  await waitFor(() => expect(screen.getAllByRole("status", { name: "Atlas needs attention" })).toHaveLength(2));
  expect(timeline()).toEqual(["O Atlas pode resumir os riscos?", "notice", "E os prazos?", "notice"]);
});

// fails if: a Run refused because the workspace's plan is held says it is out of credits or "couldn't respond", or does
// not lead who manages billing to Billing (#1349, ADR-0152)
it("a Run refused for a held plan says the plan is on hold and leads who manages billing to Billing", async () => {
  const refused = {
    ...failed,
    payload: {
      runId: RUN,
      agentId: ATLAS,
      triggerSeq: 1,
      status: "limit_reached",
      reason: "plan_held",
      requestedBy: BEA.id,
    },
  };
  const opened: string[] = [];
  roomOf(
    BEA,
    {
      [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, refused], lastSeq: 2 } },
      [`/api/rooms/${ROOM_ID}/runs/attention`]: {
        status: 200,
        body: {
          runs: [{ ...refused.payload, canDismiss: true, canRetry: false, canSeeRun: false, canEditAgent: false }],
        },
      },
    },
    { onOpenBilling: () => opened.push("billing") },
  );

  const line = await noticeLine();

  expect(line).toHaveTextContent(
    /^Atlas can't start: this workspace's plan is on hold, pending paymentGo to BillingDismiss$/,
  );
  fireEvent.click(within(line).getByRole("link", { name: "Go to Billing" }));
  expect(opened).toEqual(["billing"]);
});

// fails if: a Run refused because its agent reached its credit cap says "couldn't respond" or the workspace is out of
// credits, or does not lead who manages billing to Billing (#1369, ADR-0164)
it("a Run refused for its agent's credit cap says the cap is reached and leads who manages billing to Billing", async () => {
  const refused = {
    ...failed,
    payload: {
      runId: RUN,
      agentId: ATLAS,
      triggerSeq: 1,
      status: "limit_reached",
      reason: "agent_cap",
      requestedBy: BEA.id,
    },
  };
  const opened: string[] = [];
  roomOf(
    BEA,
    {
      [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, refused], lastSeq: 2 } },
      [`/api/rooms/${ROOM_ID}/runs/attention`]: {
        status: 200,
        body: {
          runs: [{ ...refused.payload, canDismiss: true, canRetry: false, canSeeRun: false, canEditAgent: false }],
        },
      },
    },
    { onOpenBilling: () => opened.push("billing") },
  );

  const line = await noticeLine();

  expect(line).toHaveTextContent(/^Atlas can't start: it reached its usage limitGo to BillingDismiss$/);
  fireEvent.click(within(line).getByRole("link", { name: "Go to Billing" }));
  expect(opened).toEqual(["billing"]);
});
