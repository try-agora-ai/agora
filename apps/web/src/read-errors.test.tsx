import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NO_EVENTS, NO_ROOMS, ROOM_A, ROOMS, renderApp, roomDetail, SIGNED_IN, USER } from "@/testing/render-app.tsx";

const FAILED = { status: 503, body: {} };
const MESSAGE = "Agora couldn't load this.";
const EVENTS = `/api/rooms/${ROOM_A.id}/events`;
const ATTENTION = `/api/rooms/${ROOM_A.id}/runs/attention`;

// fails if: opening Agora has no branded recovery or retries more than the failed session reading
it("the app opening retries its failed reading without leaving the page", async () => {
  const api = renderApp({ "/api/me": [FAILED, SIGNED_IN], "/api/rooms": NO_ROOMS });
  expect(await screen.findByRole("alert")).toHaveTextContent(MESSAGE);
  expect(screen.getByRole("heading", { name: "Agora" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Work" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.api.requests.filter((call) => call === "GET /api/me")).toHaveLength(2);
  expect(api.visited).toEqual([]);
});

// fails if: the Rooms list error leaves Work blank or retry reloads the session
it("the Rooms list retries only its failed reading", async () => {
  const api = renderApp({ "/api/me": SIGNED_IN, "/api/rooms": [FAILED, NO_ROOMS] });
  await screen.findByRole("alert");
  const before = api.api.requests.length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "No Rooms yet" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.api.requests.slice(before)).toEqual(["GET /api/rooms"]);
  expect(api.visited).toEqual([]);
});

// fails if: the failed Room cannot recover locally, or the sidebar and session are read again
it("the opened Room retries only its failed reading", async () => {
  const api = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: [FAILED, roomDetail(ROOM_A)],
      [EVENTS]: NO_EVENTS,
      [ATTENTION]: { status: 200, body: { runs: [] } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(MESSAGE);
  const before = api.api.requests.length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: ROOM_A.name });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.api.requests.slice(before).every((call) => call.startsWith(`GET /api/rooms/${ROOM_A.id}`))).toBe(true);
  expect(api.visited).toEqual([]);
});

// fails if: clicking the already selected Room after a failure does nothing
it("clicking the failed Room in the sidebar reads it again", async () => {
  const api = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: [FAILED, roomDetail(ROOM_A)],
      [EVENTS]: NO_EVENTS,
      [ATTENTION]: { status: 200, body: { runs: [] } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("alert");
  fireEvent.click(within(screen.getByRole("navigation", { name: "Sidebar" })).getByRole("link", { name: ROOM_A.name }));
  await screen.findByRole("heading", { name: ROOM_A.name });
  expect(api.api.requests.filter((call) => call === `GET /api/rooms/${ROOM_A.id}`)).toHaveLength(2);
});

// fails if: a 503 in Agents has no local retry or fetches models as part of the list
it("Agents retries only its failed list reading", async () => {
  const api = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": [FAILED, { status: 200, body: { agents: [], canCreate: true } }],
      "/api/agents/models": { status: 503, body: {} },
    },
    "/library/agents",
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(MESSAGE);
  const before = api.api.requests.length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("button", { name: "New agent" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.api.requests.slice(before)).toEqual(["GET /api/agents"]);
  expect(api.api.requests).not.toContain("GET /api/agents/models");
});

// fails if: Tools cannot recover from a 503 without rereading another area
it("Tools retries only its failed reading", async () => {
  const api = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/tools": [FAILED, { status: 200, body: { tools: [] } }],
    },
    "/library/tools",
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(MESSAGE);
  const before = api.api.requests.length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "No tools yet" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.api.requests.slice(before)).toEqual(["GET /api/library/tools"]);
});

// fails if: Collections has no retry after a failed reading or repeats unrelated reads
it("Collections retries its failed reading", async () => {
  const api = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/collections": [FAILED, { status: 200, body: { collections: [], canCreate: false } }],
    },
    "/library/collections",
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(MESSAGE);
  const before = api.api.requests.length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "No collections shared with you" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.api.requests.slice(before)).toEqual(["GET /api/collections"]);
});

// fails if: Members cannot recover from its failed reading or keeps the old error after recovery
it("Members retries only its failed reading", async () => {
  const api = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/members": [
        FAILED,
        {
          status: 200,
          body: {
            members: [{ userId: USER.id, name: USER.name, email: USER.email, role: "owner", canCreateAgents: true }],
            invites: [],
          },
        },
      ],
    },
    "/manage/members",
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(MESSAGE);
  const before = api.api.requests.length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("button", { name: "Invite people" });
  await waitFor(() => expect(screen.getByRole("button", { name: "Invite people" })).toBeEnabled());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.api.requests.slice(before)).toEqual(["GET /api/members"]);
});

// fails if: All rooms cannot recover its list without reloading the app
it("All rooms retries only its failed reading", async () => {
  const api = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms/all": [FAILED, { status: 200, body: { rooms: [] } }],
    },
    "/manage/rooms",
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(MESSAGE);
  const before = api.api.requests.length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("list", { name: "Rooms of the workspace" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.api.requests.slice(before)).toEqual(["GET /api/rooms/all"]);
});

// fails if: Runs only says Try again in prose or retry reloads the filters
it("Runs retries only its failed reading", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-16T12:00:00.000Z") });
  try {
    const api = renderApp(
      {
        "/api/me": SIGNED_IN,
        "/api/rooms/all": { status: 200, body: { rooms: [] } },
        "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
        "/api/runs?from=2026-10-09T12%3A00%3A00.000Z": [
          FAILED,
          { status: 200, body: { runs: [], next: null, total: { count: 0, costMicroUsd: 0 } } },
        ],
      },
      "/manage/runs",
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(MESSAGE);
    const before = api.api.requests.length;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("No runs in this period.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.api.requests.slice(before)).toEqual(["GET /api/runs?from=2026-10-09T12%3A00%3A00.000Z"]);
  } finally {
    vi.useRealTimers();
  }
});

// fails if: a model outage blocks the list, models are fetched before the form, or retry loses the draft
it("Agents loads models only in its form and retries them without losing the draft", async () => {
  const api = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
      "/api/agents/models": [
        FAILED,
        { status: 200, body: { models: [{ id: "gpt-5", name: "GPT-5", provider: "openai" }] } },
      ],
      "/api/agents/tools": { status: 200, body: { tools: [] } },
    },
    "/library/agents",
  );
  await screen.findByRole("button", { name: "New agent" });
  expect(api.api.requests).not.toContain("GET /api/agents/models");
  fireEvent.click(screen.getByRole("button", { name: "New agent" }));
  const form = within(await screen.findByRole("dialog"));
  fireEvent.change(form.getByLabelText("Name"), { target: { value: "My draft" } });
  expect(await form.findByRole("alert")).toHaveTextContent(MESSAGE);
  const before = api.api.requests.length;
  fireEvent.click(form.getByRole("button", { name: "Try again" }));
  await form.findByRole("option", { name: "GPT-5" });
  expect(form.getByLabelText("Name")).toHaveValue("My draft");
  expect(form.queryByRole("alert")).toBeNull();
  expect(api.api.requests.slice(before)).toEqual(["GET /api/agents/models"]);
});

// fails if: repeated clicks start another reading while the retry is still awaiting its answer
it("a read retry waits for its answer before offering another attempt", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = renderApp({ "/api/me": [FAILED, held.promise], "/api/rooms": NO_ROOMS });
  const retry = await screen.findByRole("button", { name: "Try again" });
  fireEvent.click(retry);
  expect(retry).toBeDisabled();
  fireEvent.click(retry);
  expect(api.api.requests.filter((call) => call === "GET /api/me")).toHaveLength(2);
  held.resolve(FAILED);
  await waitFor(() => expect(retry).toBeEnabled());
});
