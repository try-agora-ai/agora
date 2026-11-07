import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderApp, SIGNED_IN, sidebar, USER, WORKSPACE } from "../testing/render-app.tsx";

// #949: Manage → Usage, for Owners: what the workspace's runs of this month cost, by agent, person and day.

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
const OCTOBER = `/api/usage?${new URLSearchParams({
  from: "2026-09-30T15:00:00.000Z",
  to: "2026-10-31T15:00:00.000Z",
  timeZone: "Asia/Tokyo",
})}`;
const USAGE = {
  status: 200,
  body: {
    total: { count: 3, costMicroUsd: 4_500_000 },
    agents: [
      { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", agentName: "Echo", count: 1, costMicroUsd: 3_000_000 },
      { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2", agentName: "Atlas", count: 2, costMicroUsd: 1_500_000 },
    ],
    people: [
      { userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Bea Souza", count: 3, costMicroUsd: 4_500_000 },
    ],
    days: [
      { day: "2026-10-01", count: 2, costMicroUsd: 1_500_000 },
      { day: "2026-10-16", count: 1, costMicroUsd: 3_000_000 },
    ],
  },
};
const EMPTY = {
  status: 200,
  body: { total: { count: 0, costMicroUsd: 0 }, agents: [], people: [], days: [] },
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
// spend, runs, top agents and people, a day or the size of a bar are wrong, or there is no way on to Runs
it("Manage leads an Owner to Usage, with this month's spend, runs, top agents and people, each day and Runs", async () => {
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
  expect(screen.getByText(/^What the runs of agents in Acme cost this month\. Costs are estimates/)).toBeVisible();
  const spend = await screen.findByRole("region", { name: "Estimated spend" });
  expect(spend).toHaveTextContent("Estimated spend$4.50October 2026");
  expect(screen.getByRole("region", { name: "Runs this month" })).toHaveTextContent("Runs3");
  expect(items("Top agents")).toEqual(["Echo: $3.00, 1 run", "Atlas: $1.50, 2 runs"]);
  expect(items("Top people")).toEqual(["Bea Souza: $4.50, 3 runs"]);
  const days = items("Spend by day");
  expect(days).toHaveLength(31);
  expect(days[0]).toBe("Oct 1: $1.50, 2 runs");
  expect(days[1]).toBe("Oct 2: $0.00, 0 runs");
  expect(days[15]).toBe("Oct 16: $3.00, 1 run");
  expect(days[30]).toBe("Oct 31: $0.00, 0 runs");
  const chart = within(screen.getByRole("list", { name: "Spend by day" })).getAllByRole("listitem");
  expect(chart[15]).toHaveAttribute("title", "Oct 16: $3.00, 1 run");
  expect(bars("Spend by day", "height").slice(0, 3)).toEqual(["50%", "0%", "0%"]);
  expect(bars("Spend by day", "height")[15]).toBe("100%");
  expect(screen.getByRole("region", { name: "Spend by day" })).toHaveTextContent("Spend by dayOct 1Oct 31");
  expect(bars("Top agents", "width")).toEqual(["100%", "50%"]);

  fireEvent.click(screen.getByRole("link", { name: "See every run" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Runs" })).toBeVisible();
  expect(window.location.pathname).toBe("/manage/runs");
});

// fails if: a spend too small for its share still draws no bar beside a day that spent far more, a dollar shows with
// four decimals or a tenth of a cent with two
it("a day that spent little still shows a sliver of a bar", async () => {
  const days = [
    { day: "2026-10-01", count: 1, costMicroUsd: 1_000_000 },
    { day: "2026-10-02", count: 1, costMicroUsd: 1_000 },
  ];
  renderApp({ "/api/me": SIGNED_IN, [OCTOBER]: { status: 200, body: { ...USAGE.body, days } } }, "/manage/usage");

  await screen.findByRole("list", { name: "Spend by day" });

  expect(bars("Spend by day", "height").slice(0, 3)).toEqual(["100%", "2%", "0%"]);
  expect(items("Spend by day").slice(0, 2)).toEqual(["Oct 1: $1.00, 1 run", "Oct 2: $0.0010, 1 run"]);
});

// fails if: runs that spent nothing draw bars of no number instead of empty ones
it("runs that spent nothing draw empty bars", async () => {
  const free = {
    total: { count: 2, costMicroUsd: 0 },
    agents: [{ agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", agentName: "Echo", count: 2, costMicroUsd: 0 }],
    people: [],
    days: [{ day: "2026-10-01", count: 2, costMicroUsd: 0 }],
  };
  renderApp({ "/api/me": SIGNED_IN, [OCTOBER]: { status: 200, body: free } }, "/manage/usage");

  await screen.findByRole("list", { name: "Spend by day" });

  expect(bars("Spend by day", "height").slice(0, 2)).toEqual(["0%", "0%"]);
  expect(bars("Top agents", "width")).toEqual(["0%"]);
});

// fails if: Usage says it failed while it is still being read, or leaving it leaves its reading alive
it("Usage says it is loading while it is read, and leaving it cancels the reading", async () => {
  const { api } = renderApp(
    { "/api/me": SIGNED_IN, [OCTOBER]: Promise.withResolvers<never>().promise },
    "/manage/usage",
  );

  expect(await screen.findByRole("status", { name: "Loading usage" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Couldn’t load usage" })).toBeNull();
  const index = api.requests.findIndex((request) => request.startsWith("GET /api/usage"));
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

// fails if: a month without runs shows a blank page instead of saying so, or a spend other than zero; or Usage is
// not found at its address with a trailing slash
it("a month without runs says so, with nothing spent", async () => {
  renderApp({ "/api/me": SIGNED_IN, [OCTOBER]: EMPTY }, "/manage/usage/");

  expect(await screen.findByText("No runs this month.")).toBeVisible();
  expect(screen.getByRole("region", { name: "Estimated spend" })).toHaveTextContent(
    /^Estimated spend\$0\.00October 2026$/,
  );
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

// fails if: a Manager, who sees Usage (ADR-0107), is taken away from it, or is offered the way on to Runs, which only
// an Owner reads
it("a Manager opens Usage at its address, with the spend and without See every run", async () => {
  window.history.replaceState(null, "", "/manage/usage");
  const asManager = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "manager" } } };
  renderApp(
    { "/api/me": asManager, "/api/rooms": { status: 200, body: { rooms: [] } }, [OCTOBER]: USAGE },
    "/manage/usage",
  );

  expect(await screen.findByRole("region", { name: "Estimated spend" })).toHaveTextContent("Estimated spend$4.50");
  expect(screen.getByRole("heading", { level: 1, name: "Usage" })).toBeVisible();
  expect(within(sidebar()).getByRole("link", { name: "Usage" })).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("link", { name: "See every run" })).toBeNull();
  expect(window.location.pathname).toBe("/manage/usage");
});
