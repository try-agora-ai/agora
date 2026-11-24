import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderApp, SIGNED_IN, sidebar, USER, WORKSPACE } from "../testing/render-app.tsx";

// #949: Manage → Usage, for Owners and Managers; #1340: in credits, from each use, by agent, person, source and day.

beforeEach(() => {
  // Tokyo keeps UTC+9 all year: its October starts at 15:00 UTC on September 30th, which the request has to carry.
  vi.stubEnv("TZ", "Asia/Tokyo");
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-16T12:00:00.000Z") });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const AS_MEMBER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };
const OCTOBER = `/api/usage/credits?${new URLSearchParams({
  from: "2026-09-30T15:00:00.000Z",
  to: "2026-10-31T15:00:00.000Z",
  timeZone: "Asia/Tokyo",
})}`;
const CREDITS = {
  total: { count: 3, millicredits: 4_500_000 },
  agents: [
    { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", agentName: "Echo", count: 1, millicredits: 3_000_000 },
    { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2", agentName: "Atlas", count: 2, millicredits: 1_500_000 },
  ],
  people: [
    { userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Bea Souza", count: 3, millicredits: 4_500_000 },
  ],
  sources: [{ source: "run", count: 3, millicredits: 4_500_000 }],
  days: [
    { day: "2026-10-01", count: 2, millicredits: 1_500_000 },
    { day: "2026-10-16", count: 1, millicredits: 3_000_000 },
  ],
};
/** As an Owner reads it: with what the uses cost in dollars and the profile by model. */
const USAGE = {
  status: 200,
  body: {
    ...CREDITS,
    costMicroUsd: 1_500_000,
    models: [
      {
        model: "gpt-6-luna",
        runs: 2,
        calls: 3,
        unknownCalls: 0,
        avgInputTokens: 9_000,
        avgCacheReadTokens: 15_000,
        avgCacheWriteTokens: 0,
        avgOutputTokens: 800,
        avgReasoningTokens: 120,
      },
    ],
  },
};
const EMPTY = {
  status: 200,
  body: {
    total: { count: 0, millicredits: 0 },
    agents: [],
    people: [],
    sources: [],
    days: [],
    costMicroUsd: 0,
    models: [],
  },
};

const items = (name: string) =>
  within(screen.getByRole("list", { name }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label") ?? item.textContent);

/** The size each item's bar is drawn at, in the list `name`: a day's height, an agent's or person's width. */
const bars = (name: string, side: "height" | "width") =>
  within(screen.getByRole("list", { name }))
    .getAllByRole("listitem")
    .map((item) => item.querySelector<HTMLElement>("[style]")?.style[side]);

// fails if: Manage does not lead an Owner to Usage or shows it on another page, the month is not the person's, the
// credits, calls, cost, top agents, people and sources, a day or the size of a bar are wrong, the profile by model is
// missing, or there is no way on to Runs
it("Manage leads an Owner to Usage in credits, with each day, the top agents, people and sources, cost and models", async () => {
  renderApp(
    { "/api/me": SIGNED_IN, "/api/members": { status: 200, body: { members: [], invites: [] } }, [OCTOBER]: USAGE },
    "/manage/members",
  );
  expect(await screen.findByRole("heading", { level: 1, name: "People" })).toBeVisible();
  expect(screen.queryByRole("heading", { level: 1, name: "Usage" })).toBeNull();

  fireEvent.click(await within(sidebar()).findByRole("link", { name: "Usage" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Usage" })).toBeVisible();
  expect(window.location.pathname).toBe("/manage/usage");
  expect(within(sidebar()).getByRole("link", { name: "Usage" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByText("The credits the agents of Acme used this month, from each call to a model.")).toBeVisible();
  const used = await screen.findByRole("region", { name: "Credits used" });
  expect(used).toHaveTextContent("Credits used4,500October 2026");
  expect(screen.getByRole("region", { name: "Model calls this month" })).toHaveTextContent("Model calls3");
  expect(screen.getByRole("region", { name: "Model cost" })).toHaveTextContent("Model cost$1.50");
  expect(screen.queryByRole("note", { name: "Estimated usage" })).toBeNull();
  expect(items("Top agents")).toEqual([
    "Echo: 3,000 credits, 1 model call, 67%",
    "Atlas: 1,500 credits, 2 model calls, 33%",
  ]);
  expect(items("Top people")).toEqual(["Bea Souza: 4,500 credits, 3 model calls, 100%"]);
  expect(items("By source")).toEqual(["Agent runs: 4,500 credits, 3 model calls, 100%"]);
  const days = items("Credits by day");
  expect(days).toHaveLength(31);
  expect(days[0]).toBe("Oct 1: 1,500 credits, 2 model calls");
  expect(days[1]).toBe("Oct 2: 0 credits, 0 model calls");
  expect(days[15]).toBe("Oct 16: 3,000 credits, 1 model call");
  const chart = within(screen.getByRole("list", { name: "Credits by day" })).getAllByRole("listitem");
  expect(chart[15]).toHaveAttribute("title", "Oct 16: 3,000 credits, 1 model call");
  expect(bars("Credits by day", "height").slice(0, 3)).toEqual(["50%", "0%", "0%"]);
  expect(bars("Credits by day", "height")[15]).toBe("100%");
  expect(bars("Top agents", "width")).toEqual(["100%", "50%"]);
  const models = within(screen.getByRole("table", { name: "Usage by model" })).getAllByRole("row");
  expect(models.map((row) => row.textContent)).toEqual([
    "ModelRunsCallsInputCache readCache writeOutputReasoning",
    "gpt-6-luna239,00015,0000800120",
  ]);

  fireEvent.click(screen.getByRole("link", { name: "See every run" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Runs" })).toBeVisible();
  expect(window.location.pathname).toBe("/manage/runs");
});

// fails if: a use too small for its share still draws no bar beside a day that used far more, or a fraction of a
// credit is rounded away
it("a day that used little still shows a sliver of a bar, to the hundredth of a credit", async () => {
  const days = [
    { day: "2026-10-01", count: 1, millicredits: 1_000_000 },
    { day: "2026-10-02", count: 1, millicredits: 1_830 },
  ];
  renderApp({ "/api/me": SIGNED_IN, [OCTOBER]: { status: 200, body: { ...USAGE.body, days } } }, "/manage/usage");

  await screen.findByRole("list", { name: "Credits by day" });

  expect(bars("Credits by day", "height").slice(0, 3)).toEqual(["100%", "2%", "0%"]);
  expect(items("Credits by day").slice(0, 2)).toEqual([
    "Oct 1: 1,000 credits, 1 model call",
    "Oct 2: 1.83 credits, 1 model call",
  ]);
});

// fails if: Usage does not say which part of the month was estimated from the Runs from before the usage events
// (#1348, ADR-0156), or says so of a month all of whose use was recorded call by call
it("Usage says how much of the month was estimated from the Runs from before each call was recorded", async () => {
  const sources = [
    { source: "run", count: 1, millicredits: 3_000_000 },
    { source: "run_estimated", count: 2, millicredits: 1_500_000 },
  ];
  renderApp({ "/api/me": SIGNED_IN, [OCTOBER]: { status: 200, body: { ...USAGE.body, sources } } }, "/manage/usage");

  expect(await screen.findByRole("note", { name: "Estimated usage" })).toHaveTextContent(
    "1,500 credits of this month, from 2 runs, are estimated from what each run spent: they ran before Agora recorded each model call. A run counts as one model call.",
  );
  expect(items("By source")).toEqual([
    "Agent runs: 3,000 credits, 1 model call, 67%",
    "Agent runs, estimated: 1,500 credits, 2 model calls, 33%",
  ]);
});

// fails if: uses that cost nothing (by the subscription, or refunded) draw bars of no number instead of empty ones
it("uses that cost no credits draw empty bars", async () => {
  const free = {
    total: { count: 2, millicredits: 0 },
    agents: [{ agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", agentName: "Echo", count: 2, millicredits: 0 }],
    people: [],
    sources: [],
    days: [{ day: "2026-10-01", count: 2, millicredits: 0 }],
  };
  renderApp({ "/api/me": SIGNED_IN, [OCTOBER]: { status: 200, body: free } }, "/manage/usage");

  await screen.findByRole("list", { name: "Credits by day" });

  expect(bars("Credits by day", "height").slice(0, 2)).toEqual(["0%", "0%"]);
  expect(bars("Top agents", "width")).toEqual(["0%"]);
  expect(items("Top agents")).toEqual(["Echo: 0 credits, 2 model calls, 0%"]);
});

// fails if: Usage says it failed while it is still being read, or leaving it leaves its reading alive
it("Usage says it is loading while it is read, and leaving it cancels the reading", async () => {
  const { api } = renderApp(
    { "/api/me": SIGNED_IN, [OCTOBER]: Promise.withResolvers<never>().promise },
    "/manage/usage",
  );

  expect(await screen.findByRole("status", { name: "Loading usage" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Couldn’t load usage" })).toBeNull();
  const index = api.requests.findIndex((request) => request.startsWith("GET /api/usage/credits"));
  fireEvent.click(within(sidebar()).getByRole("link", { name: "People" }));

  await waitFor(() => expect(api.signals[index]?.aborted).toBe(true));
});

// fails if: a session that ended while Usage is read leaves the person on an error instead of signing them out
it("a session that ended while Usage is read signs the person out", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      [OCTOBER]: {
        status: 401,
        body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
      },
    },
    "/manage/usage",
  );

  expect(await screen.findByRole("heading", { name: "Welcome to Agora" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Couldn’t load usage" })).toBeNull();
});

// fails if: a month without use shows a blank page instead of saying so, or credits other than zero; or Usage is not
// found at its address with a trailing slash
it("a month without use says so, with no credits used", async () => {
  renderApp({ "/api/me": SIGNED_IN, [OCTOBER]: EMPTY }, "/manage/usage/");

  expect(await screen.findByText("No usage this month.")).toBeVisible();
  expect(screen.getByRole("region", { name: "Credits used" })).toHaveTextContent(/^Credits used0October 2026$/);
  expect(screen.queryByRole("list", { name: "Top agents" })).toBeNull();
});

// fails if: Usage that fails to load does not say so as Library's lists do, with Try again, or keeps saying it failed
// while it is read again
it("Usage that fails to load says Couldn’t load usage, and Try again reads it again", async () => {
  const again = Promise.withResolvers<typeof USAGE>();
  renderApp({ "/api/me": SIGNED_IN, [OCTOBER]: [{ status: 500, body: {} }, again.promise] }, "/manage/usage");

  expect(await screen.findByRole("heading", { name: "Couldn’t load usage" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  expect(await screen.findByRole("status", { name: "Loading usage" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Couldn’t load usage" })).toBeNull();
  again.resolve(USAGE);
  await waitFor(() => expect(items("Top agents")).toHaveLength(2));
});

// fails if: a member of the workspace sees Usage, or reaches it by its address
it("a member does not see Usage and gets Work at its address", async () => {
  renderApp({ "/api/me": AS_MEMBER, "/api/rooms": { status: 200, body: { rooms: [] } } }, "/manage/usage");

  await screen.findByRole("navigation", { name: "Sidebar" });

  expect(screen.queryByRole("heading", { level: 1, name: "Usage" })).toBeNull();
  expect(within(sidebar()).queryByRole("link", { name: "Usage" })).toBeNull();
});

// fails if: a Manager, who sees Usage (ADR-0107), is taken away from it, is offered the way on to Runs, which only an
// Owner reads, or is shown money, which the API does not send them (#1340)
it("a Manager opens Usage at its address, in credits, without money nor See every run", async () => {
  window.history.replaceState(null, "", "/manage/usage");
  const asManager = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "manager" } } };
  renderApp(
    {
      "/api/me": asManager,
      "/api/rooms": { status: 200, body: { rooms: [] } },
      [OCTOBER]: { status: 200, body: CREDITS },
    },
    "/manage/usage",
  );

  expect(await screen.findByRole("region", { name: "Credits used" })).toHaveTextContent("Credits used4,500");
  expect(screen.getByRole("heading", { level: 1, name: "Usage" })).toBeVisible();
  expect(within(sidebar()).getByRole("link", { name: "Usage" })).toHaveAttribute("aria-current", "page");
  expect(within(sidebar()).queryByRole("link", { name: "Billing" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Model cost" })).toBeNull();
  expect(screen.queryByRole("table", { name: "Usage by model" })).toBeNull();
  expect(screen.queryByText(/\$/)).toBeNull();
  expect(screen.queryByRole("link", { name: "See every run" })).toBeNull();
  expect(window.location.pathname).toBe("/manage/usage");
});
