import type { RoutineResponse } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { localTimeZone } from "@/lib/routine-schedule.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { RoutinesPage } from "./routines-page.tsx";

const AGENT = { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Atlas" };
const ROOM = { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a1a1", name: "Launch" };
const USER = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b1", name: "Ada Lovelace" };

const STANDUP: RoutineResponse = {
  id: "routine_0199e5c2-7f3a-7b4c-8d5e-6f708192a5a1",
  name: "Standup",
  instructions: "Summarize yesterday.",
  agent: AGENT,
  room: ROOM,
  trigger: { type: "schedule", cron: "0 9 * * 1-5", timezone: "America/Sao_Paulo" },
  status: "active",
  pausedReason: null,
  consecutiveFailures: 0,
  nextRunAt: "2026-11-16T12:00:00.000Z",
  lastFiring: null,
  createdBy: USER,
  createdAt: "2026-11-01T10:00:00.000Z",
  canEdit: true,
};

const ALERTS: RoutineResponse = {
  ...STANDUP,
  id: "routine_0199e5c2-7f3a-7b4c-8d5e-6f708192a5a2",
  name: "Deploy alerts",
  trigger: { type: "webhook" },
  status: "paused",
  pausedReason: "failing",
  consecutiveFailures: 3,
  nextRunAt: null,
  lastFiring: {
    id: "firing_0199e5c2-7f3a-7b4c-8d5e-6f708192a6a1",
    trigger: "webhook",
    status: "refused",
    reason: "agent_left_room",
    firedAt: "2026-11-12T10:00:00.000Z",
    roomSeq: null,
    run: null,
  },
};

const calls: string[] = [];

function renderPage(routes: Parameters<typeof fakeApiFetch>[0], agentId: string | null = null) {
  const api = fakeApiFetch({ "/api/routines": { status: 200, body: { routines: [STANDUP, ALERTS] } }, ...routes });
  render(
    <RoutinesPage
      client={createApiClient({ fetch: api.fetch })}
      agentId={agentId}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => calls.push("signed out")}
      onShowAll={() => calls.push("show all")}
      onOpenRoom={(roomId) => calls.push(`room ${roomId}`)}
    />,
  );
  return api;
}

const rowOf = async (name: string) => {
  const heading = await screen.findByRole("heading", { level: 2, name });
  const row = heading.closest("li");
  if (!row) throw new Error(`No row for ${name}`);
  return within(row);
};

// fails if: a row leaves out its agent, Room or trigger, or its state chips do not tell active from paused and failing
it("lists each routine with its agent, Room, trigger and state", async () => {
  renderPage({});

  const standup = await rowOf("Standup");
  expect(standup.getByText("Atlas")).toBeVisible();
  expect(standup.getByRole("button", { name: "Launch" })).toBeVisible();
  expect(standup.getByText("Weekdays at 9:00 AM (America/Sao_Paulo)")).toBeVisible();
  expect(standup.getByText("Active")).toBeVisible();
  expect(standup.getByText(/^Next run /)).toBeVisible();
  expect(standup.queryByText(/Failing/)).toBeNull();

  const alerts = await rowOf("Deploy alerts");
  expect(alerts.getByText("Webhook")).toBeVisible();
  expect(alerts.getByText("Paused")).toBeVisible();
  expect(alerts.getByText("Failing (3 in a row)")).toBeVisible();
  expect(alerts.getByText(/Refused: Agent left room$/)).toBeVisible();
  expect(alerts.getByRole("button", { name: "Resume" })).toBeVisible();
  expect(alerts.getByRole("button", { name: "New webhook URL" })).toBeVisible();
});

// fails if: the agent's filter is not sent to the API
it("asks only the agent's routines when filtered by agent", async () => {
  const api = renderPage(
    { [`/api/routines?agentId=${AGENT.id}`]: { status: 200, body: { routines: [STANDUP] } } },
    AGENT.id,
  );

  expect(await screen.findByText("Showing the Routines of Atlas.")).toBeVisible();
  expect(api.requests).toContain(`GET /api/routines?agentId=${AGENT.id}`);
});

// fails if: History does not read the firings or leaves out a firing's trigger and result
it("History shows each firing with its trigger and result", async () => {
  renderPage({
    [`/api/routines/${STANDUP.id}/firings`]: {
      status: 200,
      body: {
        firings: [
          {
            id: "firing_0199e5c2-7f3a-7b4c-8d5e-6f708192a6a2",
            trigger: "manual",
            status: "requested",
            reason: null,
            firedAt: "2026-11-12T12:00:00.000Z",
            roomSeq: 4,
            run: { id: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a7a1", status: "done" },
          },
        ],
      },
    },
  });

  const standup = await rowOf("Standup");
  fireEvent.click(standup.getByRole("button", { name: "History" }));
  const table = await standup.findByRole("table");
  expect(within(table).getByText("Run now")).toBeVisible();
  expect(within(table).getByText("Done")).toBeVisible();
});

async function fillFromTemplate(template: string) {
  fireEvent.click(await screen.findByRole("button", { name: "New routine" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: template }));
  const room = within(dialog).getByLabelText("Room");
  await waitFor(() => expect(within(room).getByRole("option", { name: "Launch" })).toBeInTheDocument());
  fireEvent.change(room, { target: { value: ROOM.id } });
  const agent = within(dialog).getByLabelText("Agent");
  await waitFor(() => expect(within(agent).getByRole("option", { name: "Atlas" })).toBeInTheDocument());
  fireEvent.change(agent, { target: { value: AGENT.id } });
  return dialog;
}

const ROOM_READS = {
  "/api/rooms": { status: 200, body: { rooms: [{ ...ROOM, createdAt: "2026-10-02T10:00:00.000Z" }] } },
  [`/api/rooms/${ROOM.id}`]: {
    status: 200,
    body: {
      ...ROOM,
      createdAt: "2026-10-02T10:00:00.000Z",
      members: [{ userId: USER.id, name: USER.name, role: "admin" }],
      agents: [{ agentId: AGENT.id, name: AGENT.name, archived: false }],
    },
  },
};

// fails if: the Daily standup template does not fill the name, instructions and the weekday 09:00 schedule, or the
// POST leaves out the Room, the agent or the person's time zone
it("creates a routine from the Daily standup template", async () => {
  const api = renderPage({
    ...ROOM_READS,
    "POST /api/routines": {
      status: 201,
      body: { routine: { ...STANDUP, name: "Daily standup summary" }, webhookPath: null },
    },
  });

  const dialog = await fillFromTemplate("Daily standup summary");
  fireEvent.click(within(dialog).getByRole("button", { name: "Create routine" }));

  await waitFor(() => expect(api.requests).toContain("POST /api/routines"));
  expect(api.bodies.at(-1)).toEqual({
    name: "Daily standup summary",
    agentId: AGENT.id,
    roomId: ROOM.id,
    instructions: expect.stringContaining("open questions"),
    trigger: { type: "schedule", cron: "0 9 * * 1-5", timezone: localTimeZone() },
  });
  expect(await screen.findByRole("heading", { level: 2, name: "Daily standup summary" })).toBeVisible();
});

// fails if: a summary template asks about a calendar day or week, which the agent reads literally and finds empty
it.each([
  ["Daily standup summary", "last 24 hours"],
  ["Weekly report", "last 7 days"],
])("the %s template asks about the %s", async (template, window) => {
  renderPage(ROOM_READS);

  const dialog = await fillFromTemplate(template);

  const instructions = within(dialog).getByLabelText<HTMLTextAreaElement>("Instructions").value;
  expect(instructions).toContain(window);
  expect(instructions).not.toMatch(/yesterday|last week/);
});

// fails if: a webhook routine's secret URL is not shown, in full, after creating it
it("shows the webhook URL once after creating a webhook routine", async () => {
  renderPage({
    ...ROOM_READS,
    "POST /api/routines": {
      status: 201,
      body: {
        routine: { ...ALERTS, name: "Monitor webhook" },
        webhookPath: "/hooks/routines/secret-token-0123456789abcdef",
      },
    },
  });

  const dialog = await fillFromTemplate("Monitor webhook");
  fireEvent.click(within(dialog).getByRole("button", { name: "Create routine" }));

  expect(await screen.findByTestId("webhook-url")).toHaveTextContent(
    `${window.location.origin}/api/hooks/routines/secret-token-0123456789abcdef`,
  );
  expect(screen.getByText(/won't be shown again/)).toBeVisible();
});

// fails if: the refusal routine_target_unavailable is not told to the person
it("says when the agent cannot be asked in the Room", async () => {
  renderPage({
    ...ROOM_READS,
    "POST /api/routines": {
      status: 422,
      body: {
        type: "about:blank",
        title: "The agent cannot be asked in this Room",
        status: 422,
        code: "routine_target_unavailable",
        detail: "agentId: Choose an agent of the Room that you can mention there.",
      },
    },
  });

  const dialog = await fillFromTemplate("Weekly report");
  fireEvent.click(within(dialog).getByRole("button", { name: "Create routine" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent("This agent can't be asked in this Room.");
});

const firedNow = (status: "queued" | "done"): RoutineResponse => ({
  ...STANDUP,
  lastFiring: {
    id: "firing_0199e5c2-7f3a-7b4c-8d5e-6f708192a6a3",
    trigger: "manual",
    status: "requested",
    reason: null,
    firedAt: "2026-11-12T12:00:00.000Z",
    roomSeq: 5,
    run: { id: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a7a2", status },
  },
});

// fails if: a last run still queued stays "Queued" until a reload, or the list keeps being read once nothing is in
// flight
it("reads the list again while a last run is in flight, and stops once it ended", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
  try {
    const api = renderPage({
      "/api/routines": [
        { status: 200, body: { routines: [firedNow("queued")] } },
        { status: 200, body: { routines: [firedNow("done")] } },
      ],
    });
    const standup = await rowOf("Standup");
    expect(standup.getByText(/: Queued$/)).toBeVisible();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    await waitFor(() => expect(standup.getByText(/: Done$/)).toBeVisible());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(api.requests.filter((call) => call === "GET /api/routines")).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});
