import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
import { ROOM_A, ROOM_B, renderApp, roomDetail, SIGNED_IN, sidebar, USER, WORKSPACE } from "../testing/render-app.tsx";

// #22: Manage → Runs, for Owners: the workspace's runs with what each spent, filtered, in pages, with the total.

beforeEach(() => {
  // Only the date: the period's start goes into the request, and the test reads it back.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-16T12:00:00.000Z") });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const AS_MEMBER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };
const ATLAS_ID = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const BEA_ID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";

const run = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: `run_0199e5c2-7f3a-7b4c-8d5e-6f708192a4${String(n).padStart(2, "0")}`,
  roomId: ROOM_A.id,
  roomName: ROOM_A.name,
  agentId: ATLAS_ID,
  agentName: "Atlas",
  agentVersion: 3,
  model: "gpt-4.1",
  requestedBy: BEA_ID,
  requesterName: "Bea Souza",
  status: "done",
  outcome: "posted",
  modelFailureReason: null,
  createdAt: "2026-10-16T10:00:00.000Z",
  startedAt: "2026-10-16T10:00:00.000Z",
  finishedAt: "2026-10-16T10:01:12.000Z",
  durationMs: 72_000,
  activeMs: 60_000,
  steps: 3,
  inputTokens: 12_400,
  outputTokens: 860,
  costMicroUsd: 31_800,
  retryOf: null,
  retriedBy: null,
  // #311: the gate and the checker have their own tests, in Manage.runs-gate.test.tsx.
  gate: null,
  checker: null,
  waitingForAccount: false,
  ...overrides,
});
const FAILED = run(2, {
  roomId: ROOM_B.id,
  roomName: ROOM_B.name,
  status: "failed",
  outcome: "model_refused",
  durationMs: 6_000,
  steps: 1,
  inputTokens: 2_100,
  outputTokens: 0,
  costMicroUsd: 4_200,
});
const page = (runs: unknown[], next: string | null, total = { count: 38, costMicroUsd: 5_060_000 }) => ({
  status: 200,
  body: { runs, next, total },
});
const NEXT = `2026-10-16T09:00:00.000Z_${FAILED.id}`;

/** The request of the list for `query`, after the period's start of "Last 7 days". */
const runsUrl = (query: Record<string, string> = {}) =>
  `/api/runs?${new URLSearchParams({ from: "2026-10-09T12:00:00.000Z", ...query })}`;
const FILTERS = {
  "/api/rooms": { status: 200, body: { rooms: [ROOM_A, ROOM_B] } },
  "/api/rooms/all": {
    status: 200,
    body: {
      rooms: [ROOM_A, ROOM_B].map((room) => ({ ...room, admins: [], memberCount: 1, isMember: true })),
    },
  },
  "/api/agents": {
    status: 200,
    body: {
      agents: [
        {
          id: ATLAS_ID,
          name: "Atlas",
          description: "",
          instructions: "Be brief.",
          model: { id: "gpt-4.1", name: "GPT-4.1" },
          version: 3,
          archived: false,
          createdBy: { id: USER.id, name: USER.name },
          editedBy: { id: USER.id, name: USER.name },
          canManage: true,
          tools: [],
          skills: [],
          collections: [],
          hiddenCollectionCount: 0,
        },
      ],
      canCreate: true,
    },
  },
};

const rows = () =>
  within(screen.getByRole("list", { name: "Runs" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);

// fails if: Manage does not lead an Owner to Runs, or a run misses its agent, version and model, Room, who asked, how
// long it took, its steps, tokens, cost or how it ended, or the total is not the period's
it("Manage leads an Owner to Runs, with each run, what it spent and how it ended, and the period's total", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/members": { status: 200, body: { members: [], invites: [] } },
      ...FILTERS,
      [runsUrl()]: page([run(1), FAILED], null),
    },
    "/manage/members",
  );
  await screen.findByRole("navigation", { name: "Sidebar" });

  fireEvent.click(await within(sidebar()).findByRole("link", { name: "Runs" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Runs" })).toBeVisible();
  expect(window.location.pathname).toBe("/manage/runs");
  expect(within(sidebar()).getByRole("link", { name: "Runs" })).toHaveAttribute("aria-current", "page");
  await waitFor(() =>
    expect(rows()).toEqual([
      "Atlasv3 · gpt-4.1Product launchBea Souza1m 12s312.4k / 860$0.0318Done——",
      "Atlasv3 · gpt-4.1Design teamBea Souza6s12.1k / 0$0.0042Failedmodel refused——",
    ]),
  );
  const total = screen.getByRole("region", { name: "Estimated cost" });
  expect(within(total).getByText("$5.06")).toBeVisible();
  expect(within(total).getByText("38 runs · Oct 9 – Oct 16")).toBeVisible();
});

// fails if: a filter does not reach the request, or the list keeps the runs of the filter before
it("a filter asks the API again and shows only its runs", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([run(1), FAILED], null),
      [runsUrl({ status: "failed" })]: page([FAILED], null, { count: 1, costMicroUsd: 4_200 }),
    },
    "/manage/runs",
  );
  await waitFor(() => expect(rows()).toHaveLength(2));

  fireEvent.pointerDown(screen.getByRole("button", { name: "State: All states" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Failed" }));

  await waitFor(() => expect(rows()).toEqual([expect.stringContaining("Design team")]));
  expect(screen.getByRole("button", { name: "State: Failed" })).toBeVisible();
  expect(within(screen.getByRole("region", { name: "Estimated cost" })).getByText("$0.0042")).toBeVisible();
});

// fails if: a run paused for its requester's own account (#626) reads as awaiting an approval, or one paused on a
// write loses that
it("a run paused for an account shows Waiting for an account, and one paused on a write Awaiting approval", async () => {
  const paused = { status: "awaiting_approval", outcome: null, finishedAt: null, durationMs: null };
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([run(3, { ...paused, waitingForAccount: true }), run(4, paused)], null),
    },
    "/manage/runs",
  );

  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(rows()[0]).toContain("Waiting for an account");
  expect(rows()[1]).toContain("Awaiting approval");
});

// fails if: a run cancelled before it wrote anything (#37) has no state of its own in the list, or cannot be filtered
it("a cancelled run shows Cancelled and why, and the state filter asks for the cancelled runs", async () => {
  const cancelled = run(3, { status: "cancelled", outcome: "nothing_posted", steps: 0, costMicroUsd: 0 });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([run(1), cancelled], null),
      [runsUrl({ status: "cancelled" })]: page([cancelled], null, { count: 1, costMicroUsd: 0 }),
    },
    "/manage/runs",
  );
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(rows()[1]).toMatch(/Cancellednothing posted——$/);

  fireEvent.pointerDown(screen.getByRole("button", { name: "State: All states" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Cancelled" }));

  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(screen.getByRole("button", { name: "State: Cancelled" })).toBeVisible();
});

// fails if: Runs that fails to load does not say so as Library's lists do, with Try again (#433, #452)
it("Runs that fails to load says Couldn’t load runs, and Try again reads it again", async () => {
  renderApp(
    { "/api/me": SIGNED_IN, ...FILTERS, [runsUrl()]: [{ status: 500, body: {} }, page([run(1)], null)] },
    "/manage/runs",
  );

  expect(await screen.findByRole("heading", { name: "Couldn’t load runs" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(screen.queryByRole("status", { name: "Loading runs" })).toBeNull();
  expect(screen.getByText(/^Every run of an agent in Acme: who asked for it/)).toBeVisible();
});

// fails if: Load more does not ask for the page after the last one shown, or replaces the runs already shown
it("Load more brings the next page after the runs shown", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([run(1)], NEXT),
      [runsUrl({ before: NEXT })]: page([FAILED], null),
    },
    "/manage/runs",
  );

  fireEvent.click(await screen.findByRole("button", { name: "Load more" }));

  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
});

// fails if: a Load more that fails takes away the runs already shown, or gives no way to ask for the page again (#485)
it("a Load more that fails keeps the runs shown, says so beside it and tries again", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([run(1)], NEXT),
      [runsUrl({ before: NEXT })]: [{ status: 500, body: {} }, page([FAILED], null)],
    },
    "/manage/runs",
  );

  fireEvent.click(await screen.findByRole("button", { name: "Load more" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load more runs.");
  expect(rows()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: the Room filter that could not read the Rooms offers only "All rooms" without a word, or cannot read
// them again (#485)
it("a Room filter whose reading fails says so and reads the Rooms again on Try again", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      "/api/rooms/all": [{ status: 500, body: {} }, FILTERS["/api/rooms/all"]],
      [runsUrl()]: page([run(1)], null),
    },
    "/manage/runs",
  );

  expect(await screen.findByRole("alert")).toHaveTextContent("The Room filter couldn't load.");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(api.requests.filter((request) => request === "GET /api/rooms/all")).toHaveLength(2);
  expect(api.requests.filter((request) => request === "GET /api/agents")).toHaveLength(1);
});

// fails if: a page of Load more that answers after a filter was chosen joins the runs of that filter or takes its total
it("a page asked for before a filter changed does not join the filter's runs", async () => {
  let answerLate: (reply: { status: number; body: unknown }) => void = () => undefined;
  const late = new Promise<{ status: number; body: unknown }>((resolve) => {
    answerLate = resolve;
  });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([run(1)], NEXT),
      [runsUrl({ before: NEXT })]: late,
      [runsUrl({ status: "failed" })]: page([FAILED], null, { count: 1, costMicroUsd: 4_200 }),
    },
    "/manage/runs",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
  fireEvent.pointerDown(screen.getByRole("button", { name: "State: All states" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Failed" }));
  await waitFor(() => expect(rows()).toEqual([expect.stringContaining("Design team")]));

  answerLate(page([run(3)], null));
  await late;
  // One turn of the event loop: enough for the late answer to reach the list, had the screen taken it.
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(rows()).toEqual([expect.stringContaining("Design team")]);
  expect(
    within(screen.getByRole("region", { name: "Estimated cost" })).getByText("1 run · Oct 9 – Oct 16"),
  ).toBeVisible();
});

// fails if: a period without runs shows an empty table, or a failure to load is not said
it("says when the period has no runs, and when they could not be loaded", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([], null, { count: 0, costMicroUsd: 0 }),
      [runsUrl({ status: "done" })]: { status: 500, body: {} },
    },
    "/manage/runs",
  );

  expect(await screen.findByText("No runs in this period.")).toBeVisible();

  fireEvent.pointerDown(screen.getByRole("button", { name: "State: All states" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Done" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Agora couldn't load this.");
});

// fails if: a member of the workspace sees Runs, or reaches it by its address
it("a member does not see Runs and gets Work at its address", async () => {
  renderApp({ "/api/me": AS_MEMBER, "/api/rooms": { status: 200, body: { rooms: [ROOM_A] } } }, "/manage/runs");

  await screen.findByRole("navigation", { name: "Sidebar" });

  expect(screen.queryByRole("heading", { level: 1, name: "Runs" })).toBeNull();
  expect(within(sidebar()).queryByRole("link", { name: "Runs" })).toBeNull();
  expect(within(sidebar()).queryByRole("button", { name: "Manage" })).toBeNull();
});

// fails if: the Owner cannot tell a run "Try again" launched from the run it repeats (#233), or the failed one loses
// why it failed
it("a run tried again shows why it failed and that it was tried again, and the new run that it is a retry", async () => {
  const retry = run(3, {
    status: "queued",
    outcome: null,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    retryOf: FAILED.id,
  });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([retry, { ...FAILED, retriedBy: retry.id }], null),
    },
    "/manage/runs",
  );

  await waitFor(() =>
    expect(rows()).toEqual([
      "Atlasv3 · gpt-4.1Product launchBea Souza—312.4k / 860$0.0318Queuedretry——",
      "Atlasv3 · gpt-4.1Design teamBea Souza6s12.1k / 0$0.0042Failedmodel refused · tried again——",
    ]),
  );
  expect(screen.getByTitle(`Retry of ${FAILED.id}`)).toBeVisible();
  expect(screen.getByTitle(`Tried again as ${retry.id}`)).toBeVisible();
});

// fails if: in a chain of Try again (A → B → C), the run in the middle hides that it was tried again, or the run that
// tried it again (review of #235)
it("a retry that failed and was tried again shows both links", async () => {
  const first = run(4, { retriedBy: FAILED.id });
  const last = run(5, {
    status: "queued",
    outcome: null,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    retryOf: FAILED.id,
  });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([{ ...FAILED, retryOf: first.id, retriedBy: last.id }], null),
    },
    "/manage/runs",
  );

  await waitFor(() =>
    expect(rows()).toEqual([
      "Atlasv3 · gpt-4.1Design teamBea Souza6s12.1k / 0$0.0042Failedmodel refused · retry · tried again——",
    ]),
  );
  expect(screen.getByTitle(`Retry of ${first.id} · Tried again as ${last.id}`)).toBeVisible();
});

// fails if: a new Runs filter keeps the previous runs or total visible while waiting
it.each<{ label: string; choice: string; query: Record<string, string> }>([
  { label: "State: All states", choice: "Failed", query: { status: "failed" } },
  { label: "Room: All rooms", choice: "Product launch", query: { roomId: ROOM_A.id } },
  { label: "Agent: All agents", choice: "Atlas", query: { agentId: ATLAS_ID } },
  { label: "Period: Last 7 days", choice: "Last 30 days", query: { from: "2026-09-16T12:00:00.000Z" } },
  { label: "Decision: All decisions", choice: "Held or redone", query: { decision: "held_or_redone" } },
])("Runs clears the previous result while $label changes", async ({ label, choice, query }) => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([run(1)], null),
      [runsUrl(query)]: held.promise,
    },
    "/manage/runs",
  );
  await screen.findByRole("list", { name: "Runs" });
  fireEvent.pointerDown(screen.getByRole("button", { name: label }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: choice }));
  await waitFor(() => expect(api.requests).toContain(`GET ${runsUrl(query)}`));
  expect(screen.queryByRole("list", { name: "Runs" })).toBeNull();
  expect(screen.queryByText("38 runs · Oct 9 – Oct 16")).toBeNull();
  // #433: the Library's loading, which shows its skeleton only once the reading is slow (#111).
  expect(screen.getByRole("status", { name: "Loading runs" })).toBeInTheDocument();
  await act(async () => held.resolve(page([FAILED], null)));
  await screen.findByRole("list", { name: "Runs" });
});

// fails if: changing Runs filters only ignores stale answers instead of aborting their requests
it("three pending filter readings leave only the latest request alive and leaving aborts it", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([], null),
      [runsUrl({ status: "failed" })]: Promise.withResolvers<never>().promise,
      [runsUrl({ status: "cancelled" })]: Promise.withResolvers<never>().promise,
      [runsUrl({ status: "done" })]: Promise.withResolvers<never>().promise,
    },
    "/manage/runs",
  );
  await screen.findByRole("button", { name: "State: All states" });
  for (const [previous, next] of [
    ["All states", "Failed"],
    ["Failed", "Cancelled"],
    ["Cancelled", "Done"],
  ]) {
    fireEvent.pointerDown(screen.getByRole("button", { name: `State: ${previous}` }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: next }));
  }
  const signals = api.signals.filter((_, i) => api.requests[i]?.startsWith("GET /api/runs?")).slice(-3);
  expect(signals.map((signal) => signal?.aborted ?? false)).toEqual([true, true, false]);
  await openSidebarArea("Work");
  await waitFor(() => expect(signals[2]?.aborted).toBe(true));
});

// fails if: changing filters leaves an obsolete Load more reading running
it("changing filters also aborts the page requested by Load more", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([run(1)], NEXT),
      [runsUrl({ before: NEXT })]: Promise.withResolvers<never>().promise,
      [runsUrl({ status: "failed" })]: page([], null),
    },
    "/manage/runs",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
  const index = api.requests.findIndex((request) => request.includes("before="));
  fireEvent.pointerDown(screen.getByRole("button", { name: "State: All states" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Failed" }));
  expect(api.signals[index]?.aborted).toBe(true);
});

// fails if: leaving Runs leaves either filter-choice reading alive
it("leaving Runs cancels its Room and agent filter choices", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      "/api/rooms/all": Promise.withResolvers<never>().promise,
      "/api/agents": Promise.withResolvers<never>().promise,
      [runsUrl()]: page([], null),
    },
    "/manage/runs",
  );
  await waitFor(() => expect(api.requests).toContain("GET /api/agents"));
  await openSidebarArea("Work");
  await waitFor(() =>
    expect(
      ["GET /api/rooms/all", "GET /api/agents"].map((url) => api.signals[api.requests.indexOf(url)]?.aborted),
    ).toEqual([true, true]),
  );
});

// fails if: closing Run details leaves its pending decision reading alive
it("closing Run details cancels its reading", async () => {
  const listed = run(1);
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([listed], null),
      [`/api/runs/${listed.id}`]: Promise.withResolvers<never>().promise,
    },
    "/manage/runs",
  );
  fireEvent.click(await screen.findByRole("button", { name: /Atlas/ }));
  const dialog = await screen.findByRole("dialog", { name: "Atlas" });
  await waitFor(() => expect(api.requests).toContain(`GET /api/runs/${listed.id}`));
  const signal = api.signals[api.requests.indexOf(`GET /api/runs/${listed.id}`)];
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(signal?.aborted).toBe(true);
});

// fails if: the line of a failed run in a Room does not lead an Owner to that run in Runs, or leaves Work's shell (#648,
// #474)
it("See why in Runs, on a Room's line of a failed run, opens the run beside the same sidebar", async () => {
  const failure = {
    seq: 1,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
    type: "run.state_changed",
    author: { type: "system" },
    payload: { runId: FAILED.id, agentId: ATLAS_ID, triggerSeq: 1, status: "failed", requestedBy: USER.id },
    createdAt: "2026-10-16T10:00:00.000Z",
  };
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [failure], lastSeq: 1 } },
      [`/api/rooms/${ROOM_A.id}/runs/attention`]: {
        status: 200,
        body: {
          runs: [{ ...failure.payload, canDismiss: false, canRetry: false, canSeeRun: true, canEditAgent: false }],
        },
      },
      [runsUrl()]: page([run(1)], null),
      [`/api/runs/${FAILED.id}`]: { status: 200, body: { run: FAILED, gate: [], checker: null } },
    },
    `/rooms/${ROOM_A.id}`,
  );

  fireEvent.click(await screen.findByRole("link", { name: "See why in Runs" }));

  expect(await screen.findByRole("dialog", { name: "Atlas" })).toBeVisible();
  expect(window.location.pathname).toBe(`/manage/runs/${FAILED.id}`);
  expect(api.requests.filter((request) => request === "GET /api/rooms")).toHaveLength(1);
});

// fails if: a run that failed because Agora could not authenticate with the model's provider reads "model refused" in
// Runs, in its row or its detail, blaming the model for Agora's failure (#1157); or a run refused with no reason, as
// every run before #1157, stops reading "model refused"
it("a run Agora could not authenticate for reads so in its row and detail, and one with no reason as model refused", async () => {
  const unauthenticated = { ...FAILED, id: run(3).id, modelFailureReason: "oauth_auth" };
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([unauthenticated, FAILED], null),
      [`/api/runs/${unauthenticated.id}`]: { status: 200, body: { run: unauthenticated, gate: [], checker: null } },
    },
    "/manage/runs",
  );

  await waitFor(() =>
    expect(rows()).toEqual([
      "Atlasv3 · gpt-4.1Design teamBea Souza6s12.1k / 0$0.0042FailedAgora could not authenticate with the model provider——",
      "Atlasv3 · gpt-4.1Design teamBea Souza6s12.1k / 0$0.0042Failedmodel refused——",
    ]),
  );
  fireEvent.click(screen.getAllByRole("button", { name: /Agora could not authenticate/ })[0] as HTMLElement);
  const sheet = await screen.findByRole("dialog", { name: "Atlas" });
  expect(within(sheet).getByText("Agora could not authenticate with the model provider")).toBeVisible();
  expect(within(sheet).queryByText("model refused")).toBeNull();
});

// fails if: the address of a run, where the line of a failure in a Room leads an Owner (#648), does not open that run's
// detail with why it failed, also when the run is not on the list's first page, or closing it keeps the address
it("the address of a run opens its detail with why it failed, and closing it goes back to Runs", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([run(1)], null),
      [`/api/runs/${FAILED.id}`]: { status: 200, body: { run: FAILED, gate: [], checker: null } },
    },
    `/manage/runs/${FAILED.id}`,
  );

  const sheet = await screen.findByRole("dialog", { name: "Atlas" });
  expect(within(sheet).getByText(FAILED.id)).toBeVisible();
  expect(within(sheet).getByText("Design team")).toBeVisible();
  expect(within(sheet).getByText("model refused")).toBeVisible();

  fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(window.location.pathname).toBe("/manage/runs");
  expect(screen.getByRole("heading", { level: 1, name: "Runs" })).toBeVisible();
  // #474: in Work's shell, which read the list of Rooms once.
  expect(api.requests.filter((request) => request === "GET /api/rooms")).toHaveLength(1);
});
