import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ROOM_A, ROOM_B, renderApp, SIGNED_IN } from "../testing/render-app.tsx";

// #311: the gate's and the checker's decisions in Manage → Runs (design/300-gate-audit/, epic #3, P11): the columns
// Gate and Checker, the decision filter, and the run's detail in a Sheet. Never the text of a message.

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-16T12:00:00.000Z") });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ATLAS_ID = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const BEA_ID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";

/** An instant at this local time on Oct 16, 2026, so the screen shows these digits in any time zone. */
const at = (hours: number, minutes: number, seconds: number) =>
  new Date(2026, 9, 16, hours, minutes, seconds).toISOString();

const run = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: `run_0199e5c2-7f3a-7b4c-8d5e-6f708192a4${String(n).padStart(2, "0")}`,
  roomId: ROOM_A.id,
  roomName: ROOM_A.name,
  agentId: ATLAS_ID,
  agentName: "Atlas",
  agentVersion: 3,
  model: "gpt-4.1",
  requestedBy: BEA_ID,
  requesterName: "Bruno Lima",
  status: "done",
  outcome: "posted",
  modelFailureReason: null,
  createdAt: at(14, 1, 58),
  startedAt: at(14, 1, 58),
  finishedAt: at(14, 3, 10),
  durationMs: 72_000,
  activeMs: 60_000,
  steps: 7,
  inputTokens: 31_000,
  outputTokens: 2_400,
  costMicroUsd: 81_200,
  retryOf: null,
  retriedBy: null,
  gate: { decision: "released", redoCount: 0 },
  waitingForAccount: false,
  checker: "passed",
  ...overrides,
});
const WORKING = run(1, {
  status: "working",
  outcome: null,
  finishedAt: null,
  durationMs: null,
  gate: null,
  checker: null,
});
const REDONE = run(2, { gate: { decision: "redone", redoCount: 2 }, checker: "flagged" });
const HELD = run(3, {
  roomId: ROOM_B.id,
  roomName: ROOM_B.name,
  status: "failed",
  outcome: "permissions_changed",
  requesterName: "Carla Dias",
  createdAt: at(11, 20, 3),
  startedAt: at(11, 20, 3),
  costMicroUsd: 69_400,
  gate: { decision: "held", redoCount: 2 },
  checker: null,
});
const RELEASED = run(4);
const CHECKER_ERROR = run(5, {
  agentName: "Echo",
  agentVersion: 1,
  model: "gpt-4.1-mini",
  gate: { decision: "redone", redoCount: 1 },
  checker: "failed",
});

const page = (runs: unknown[], total = { count: runs.length, costMicroUsd: 81_200 }) => ({
  status: 200,
  body: { runs, next: null, total },
});
const runsUrl = (query: Record<string, string> = {}) =>
  `/api/runs?${new URLSearchParams({ from: "2026-10-09T12:00:00.000Z", ...query })}`;
const FILTERS = {
  "/api/rooms/all": {
    status: 200,
    body: {
      rooms: [ROOM_A, ROOM_B].map((room) => ({ ...room, admins: [], memberCount: 1, isMember: true })),
    },
  },
  "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
};

const rows = () =>
  within(screen.getByRole("list", { name: "Runs" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);

const chooseDecision = async (from: string, to: string) => {
  fireEvent.pointerDown(screen.getByRole("button", { name: `Decision: ${from}` }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: to }));
};

// fails if: a run misses the gate's decision with its redos or the checker's verdict, or shows one before it was taken
it("each run shows what the gate and the checker decided, and a dash before they decide", async () => {
  renderApp(
    { "/api/me": SIGNED_IN, ...FILTERS, [runsUrl()]: page([WORKING, REDONE, HELD, RELEASED, CHECKER_ERROR]) },
    "/manage/runs",
  );

  await waitFor(() =>
    expect(rows()).toEqual([
      "Atlasv3 · gpt-4.1Product launchBruno Lima—731.0k / 2.4k$0.0812Working——",
      "Atlasv3 · gpt-4.1Product launchBruno Lima1m 12s731.0k / 2.4k$0.0812DoneRedone ×2Flagged",
      "Atlasv3 · gpt-4.1Design teamCarla Dias1m 12s731.0k / 2.4k$0.0694Failedpermissions changedHeld—",
      "Atlasv3 · gpt-4.1Product launchBruno Lima1m 12s731.0k / 2.4k$0.0812DoneReleasedNot flagged",
      "Echov1 · gpt-4.1-miniProduct launchBruno Lima1m 12s731.0k / 2.4k$0.0812DoneRedone ×1Error",
    ]),
  );
  expect(screen.getByText("Gate")).toBeVisible();
  expect(screen.getByText("Checker")).toBeVisible();
  expect(
    screen.getByText(
      "Every run of an agent in Acme: who asked for it, what it cost and what the gate and the checker decided about its answer. Costs are estimates, from the tokens the model's provider reports and the model's prices.",
    ),
  ).toBeVisible();
});

// fails if: the decision filter does not reach the request, keeps the runs of the filter before, or an empty filter
// says nothing about what it filtered
it("the decision filter asks for held or redone runs, or flagged ones, and says when there are none", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([WORKING, REDONE, HELD, RELEASED]),
      [runsUrl({ decision: "held_or_redone" })]: page([REDONE, HELD]),
      [runsUrl({ decision: "flagged" })]: page([], { count: 0, costMicroUsd: 0 }),
    },
    "/manage/runs",
  );
  await waitFor(() => expect(rows()).toHaveLength(4));

  await chooseDecision("All decisions", "Held or redone");

  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(rows()).toEqual([expect.stringContaining("Redone ×2"), expect.stringContaining("Held")]);

  await chooseDecision("Held or redone", "Flagged");

  expect(await screen.findByText("No flagged runs in this period.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Decision: Flagged" })).toBeVisible();
});

// fails if: an empty Held or redone says the period has no runs at all
it("an empty Held or redone says there are no held or redone runs", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([RELEASED]),
      [runsUrl({ decision: "held_or_redone" })]: page([], { count: 0, costMicroUsd: 0 }),
    },
    "/manage/runs",
  );
  await waitFor(() => expect(rows()).toHaveLength(1));

  await chooseDecision("All decisions", "Held or redone");

  expect(await screen.findByText("No held or redone runs in this period.")).toBeVisible();
});

const detail = (overrides: Record<string, unknown>) => ({ status: 200, body: { run: REDONE, ...overrides } });

// fails if: the detail misses who asked, when, the agent or the cost, a decision of the gate, its order, time or
// reason, or the checker's score and time
it("a run's detail shows the gate's decisions in order with time and reason, and the checker's score", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([REDONE]),
      [`/api/runs/${REDONE.id}`]: detail({
        gate: [
          { decision: "redone", reason: "permissions_changed", at: at(14, 2, 11) },
          { decision: "redone", reason: "citation_outside_room", at: at(14, 2, 19) },
          { decision: "released", reason: null, at: at(14, 2, 26) },
        ],
        checker: { verdict: "flagged", score: 0.91, failure: null, at: at(14, 2, 28) },
      }),
    },
    "/manage/runs",
  );
  await waitFor(() => expect(rows()).toHaveLength(1));

  fireEvent.click(screen.getByRole("button", { name: /Atlas/ }));

  const sheet = await screen.findByRole("dialog", { name: "Atlas" });
  await waitFor(() => expect(within(sheet).getByText("Score 0.91")).toBeVisible());
  expect(within(sheet).getByText(REDONE.id)).toBeVisible();
  const facts = [...sheet.querySelectorAll("dt, dd")].map((cell) => cell.textContent);
  expect(facts).toEqual([
    "Asked by",
    "Bruno Lima",
    "Started",
    "Oct 16, 2:01:58 PM",
    "Agent",
    "v3 · gpt-4.1",
    "Cost",
    "$0.0812",
  ]);
  const steps = within(within(sheet).getByRole("list", { name: "Gate decisions" })).getAllByRole("listitem");
  expect(steps.map((step) => step.textContent)).toEqual([
    "Redone2:02:11 PMpermissions changed",
    "Redone2:02:19 PMcitation outside the Room",
    "Released2:02:26 PMposted to the Room",
  ]);
  expect(within(sheet).getByRole("region", { name: "Checker" })).toHaveTextContent("FlaggedScore 0.912:02:28 PM");
  expect(
    within(sheet).getByText("Only decisions, times and scores are kept here. The text of the answer is never shown."),
  ).toBeVisible();

  fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

// fails if: a held run's detail does not say that nothing was posted, or shows a checker verdict it cannot have
it("a held run's detail says no redos were left and that there was nothing to check", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([HELD]),
      [`/api/runs/${HELD.id}`]: detail({
        run: HELD,
        gate: [
          { decision: "redone", reason: "permissions_changed", at: at(11, 20, 17) },
          { decision: "redone", reason: "permissions_changed", at: at(11, 20, 31) },
          { decision: "held", reason: "permissions_changed", at: at(11, 20, 47) },
        ],
        checker: null,
      }),
    },
    "/manage/runs",
  );
  await waitFor(() => expect(rows()).toHaveLength(1));

  fireEvent.click(screen.getByRole("button", { name: /Atlas/ }));

  const sheet = await screen.findByRole("dialog", { name: "Atlas" });
  await waitFor(() =>
    expect(within(sheet).getAllByRole("listitem").at(-1)).toHaveTextContent(
      "Held11:20:47 AMpermissions changed · no redos left, nothing was posted",
    ),
  );
  expect(within(sheet).getByRole("region", { name: "Checker" })).toHaveTextContent(
    "—The run posted nothing, so there was nothing to check.",
  );
});

// fails if: the checker's failure is not said in words with its time
it("a released run whose checker timed out says so in its detail", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([CHECKER_ERROR]),
      [`/api/runs/${CHECKER_ERROR.id}`]: detail({
        run: CHECKER_ERROR,
        gate: [
          { decision: "redone", reason: "citation_outside_room", at: at(16, 45, 32) },
          { decision: "released", reason: null, at: at(16, 46, 50) },
        ],
        checker: { verdict: "failed", score: null, failure: "timeout", at: at(16, 47, 0) },
      }),
    },
    "/manage/runs",
  );
  await waitFor(() => expect(rows()).toHaveLength(1));

  fireEvent.click(screen.getByRole("button", { name: /Echo/ }));

  const sheet = await screen.findByRole("dialog", { name: "Echo" });
  await waitFor(() =>
    expect(within(sheet).getByRole("region", { name: "Checker" })).toHaveTextContent(
      "Errortimeout · no answer in 10 s4:47:00 PM",
    ),
  );
  expect(within(sheet).getByText(/the Room keeps seeing "Echo is writing…"\./)).toBeVisible();
});

// fails if: a detail that cannot be loaded leaves the Sheet blank instead of saying so
it("a detail that cannot be loaded says so", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([RELEASED]),
      [`/api/runs/${RELEASED.id}`]: { status: 500, body: {} },
    },
    "/manage/runs",
  );
  await waitFor(() => expect(rows()).toHaveLength(1));

  fireEvent.click(screen.getByRole("button", { name: /Atlas/ }));

  const sheet = await screen.findByRole("dialog", { name: "Atlas" });
  expect(await within(sheet).findByRole("alert")).toHaveTextContent("Couldn't load the run. Try again.");
});

// fails if: any field of the Sheet keeps the row the list had when the detail brings the run as it is now
it("a run's detail shows the run as the detail brings it, not as the list had it", async () => {
  const listed = run(6, {
    status: "working",
    outcome: null,
    finishedAt: null,
    durationMs: null,
    costMicroUsd: 19_600,
    gate: { decision: "held", redoCount: 2 },
    checker: null,
  });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([listed]),
      [`/api/runs/${listed.id}`]: detail({
        run: {
          ...listed,
          agentName: "Atlas Prime",
          agentVersion: 4,
          model: "gpt-4.1-mini",
          roomId: ROOM_B.id,
          roomName: ROOM_B.name,
          requesterName: "Carla Dias",
          status: "done",
          outcome: "posted",
          startedAt: at(14, 2, 5),
          finishedAt: at(14, 3, 10),
          durationMs: 65_000,
          costMicroUsd: 81_200,
          gate: { decision: "released", redoCount: 0 },
        },
        gate: [{ decision: "released", reason: null, at: at(14, 2, 26) }],
        checker: null,
      }),
    },
    "/manage/runs",
  );
  await waitFor(() => expect(rows()).toHaveLength(1));

  fireEvent.click(screen.getByRole("button", { name: /Atlas/ }));

  const sheet = await screen.findByRole("dialog");
  await waitFor(() => expect(within(sheet).getByRole("list", { name: "Gate decisions" })).toBeVisible());
  expect(within(sheet).getByRole("heading", { level: 2, name: "Atlas Prime" })).toBeVisible();
  expect(within(sheet).getByText("Done")).toBeVisible();
  expect(within(sheet).queryByText("Working")).toBeNull();
  expect(within(sheet).getByText(ROOM_B.name)).toBeVisible();
  expect(within(sheet).queryByText(ROOM_A.name)).toBeNull();
  const facts = [...sheet.querySelectorAll("dt, dd")].map((cell) => cell.textContent);
  expect(facts).toEqual([
    "Asked by",
    "Carla Dias",
    "Started",
    "Oct 16, 2:02:05 PM",
    "Agent",
    "v4 · gpt-4.1-mini",
    "Cost",
    "$0.0812",
  ]);
  expect(within(sheet).getByText(/the Room keeps seeing "Atlas Prime is writing…"\./)).toBeVisible();
  // The list's row was held, which would say the run posted nothing; the detail's posted it.
  expect(within(sheet).getByRole("region", { name: "Checker" })).toHaveTextContent(/releases an answer\.—$/);
});

const startedOf = async (listed: ReturnType<typeof run>) => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      ...FILTERS,
      [runsUrl()]: page([listed]),
      [`/api/runs/${listed.id}`]: detail({ run: listed, gate: [], checker: null }),
    },
    "/manage/runs",
  );
  await waitFor(() => expect(rows()).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: /Atlas/ }));
  const sheet = await screen.findByRole("dialog", { name: "Atlas" });
  await waitFor(() => expect(within(sheet).getByRole("region", { name: "Gate" })).toBeVisible());
  const facts = [...sheet.querySelectorAll("dt, dd")].map((cell) => cell.textContent);
  return facts[facts.indexOf("Started") + 1];
};

// fails if: Started shows when the run was asked for instead of when it left the agent's queue
it("a run's detail says it started when it left the queue, not when it was asked for", async () => {
  expect(await startedOf(run(7, { createdAt: at(10, 0, 0), startedAt: at(10, 5, 0) }))).toBe("Oct 16, 10:05:00 AM");
});

// fails if: a run still in the agent's queue shows a start it has not had
it("a run still in the queue has not started, and its detail says so with a dash", async () => {
  const queued = run(8, {
    status: "queued",
    outcome: null,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    gate: null,
    checker: null,
  });
  expect(await startedOf(queued)).toBe("—");
});

// fails if: the run detail never includes the year for a run from another year
it("a run's detail includes another year with precise 12-hour time", async () => {
  expect(await startedOf(run(9, { startedAt: new Date(2025, 9, 16, 12, 5, 9).toISOString() }))).toBe(
    "Oct 16, 2025, 12:05:09 PM",
  );
});

// fails if: the Runs period omits the previous year when its range crosses New Year
it("the Runs period includes the previous year when its range crosses New Year", async () => {
  vi.setSystemTime(new Date(2026, 0, 2, 12));
  const url = `/api/runs?${new URLSearchParams({ from: new Date(2025, 11, 26, 12).toISOString() })}`;
  renderApp({ "/api/me": SIGNED_IN, ...FILTERS, [url]: page([]) }, "/manage/runs");
  expect(await screen.findByText("0 runs · Dec 26, 2025 – Jan 2")).toBeVisible();
});
