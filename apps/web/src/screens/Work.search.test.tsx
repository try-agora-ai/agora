import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  NO_EVENTS,
  ROOM_A,
  ROOM_B,
  ROOMS,
  renderApp,
  roomDetail,
  SIGNED_IN,
  sidebar,
  USER,
} from "../testing/render-app.tsx";

// #651: the search of Work (Ctrl+K, or ⌘K on a Mac) and C for New Room, as work-search.tsx of the prototype draws it.

const FOUND = {
  status: 200,
  body: {
    rooms: [{ id: ROOM_A.id, name: "Product launch" }],
    messages: [
      {
        roomId: ROOM_B.id,
        roomName: "Design team",
        seq: 4,
        author: { type: "user", id: USER.id, name: "Ada Lovelace" },
        createdAt: "2026-10-31T10:00:00.000Z",
        snippet: "## The launch is on **Friday**",
      },
    ],
  },
};
const NO_WAITING = {
  approvals: [],
  agentsWaiting: [],
  failures: [],
  mentions: [],
  updates: [],
  needsYou: 0,
  updatesSinceYouLeft: 0,
};
const NOTHING = { status: 200, body: { rooms: [], messages: [] } };

function renderWork(routes: Parameters<typeof renderApp>[0] = {}) {
  window.history.replaceState(null, "", "/");
  // The home reads the agents for Create your first agent (#647); none to offer here.
  const agents = { status: 200, body: { agents: [], canCreate: false } };
  return renderApp({ "/api/me": SIGNED_IN, "/api/rooms": ROOMS, "/api/agents": agents, ...routes });
}

const field = () => screen.getByRole("searchbox", { name: "Search Work" });

// fails if: Ctrl+K does not lead to the search, or the search does not show the Rooms and messages the API found, or
// a message found does not open its Room
it("Ctrl+K puts the cursor in Search Work, which shows the Rooms and messages found and opens them", async () => {
  renderWork({
    "/api/rooms/search?q=launch": FOUND,
    [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
    [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
  });
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });

  fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
  expect(field()).toHaveFocus();
  fireEvent.change(field(), { target: { value: "launch" } });

  const results = await screen.findByRole("region", { name: "Work search results" });
  await waitFor(() => expect(within(results).getByRole("status")).toHaveTextContent("2 results"));
  expect(
    within(within(results).getByRole("region", { name: "Rooms results" })).getByRole("button", {
      name: "Product launch",
    }),
  ).toBeVisible();
  const message = within(within(results).getByRole("region", { name: "Messages results" })).getByRole("button", {
    name: /Design team.*Ada Lovelace.*The launch is on Friday/,
  });
  fireEvent.click(message);

  expect(await screen.findByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  expect(window.location.pathname).toBe(`/rooms/${ROOM_B.id}`);
  expect(field()).toHaveValue("");
});

// fails if: a search that finds nothing leaves the list of Rooms, or does not say so
it("a search that finds nothing says so, and Escape brings the Rooms back", async () => {
  renderWork({ "/api/rooms/search?q=zebra": NOTHING });
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });

  fireEvent.change(field(), { target: { value: "zebra" } });

  expect(await screen.findByText("No Rooms or messages match “zebra” in this workspace.")).toBeVisible();
  expect(within(sidebar()).queryByRole("link", { name: "Product launch" })).toBeNull();
  fireEvent.keyDown(field(), { key: "Escape" });
  expect(field()).toHaveValue("");
  expect(within(sidebar()).getByRole("link", { name: "Product launch" })).toBeVisible();
});

// fails if: ⌘K does not work on a Mac keyboard, or C does not open New Room
it("⌘K also leads to the search, and C opens New Room", async () => {
  renderWork();
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });

  fireEvent.keyDown(document.body, { key: "k", metaKey: true });
  expect(field()).toHaveFocus();
  act(() => field().blur());
  fireEvent.keyDown(document.body, { key: "c" });

  expect(await screen.findByRole("dialog", { name: "New room" })).toBeVisible();
});

// fails if: a shortcut fires while the person types in a field, so a "c" in a message opens New Room or Ctrl+K takes
// the cursor away
it("neither shortcut fires inside a text field", async () => {
  renderWork({
    [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
    [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    [`/api/rooms/${ROOM_A.id}/runs/attention`]: { status: 200, body: { runs: [] } },
    [`/api/rooms/${ROOM_A.id}/knowledge`]: { status: 200, body: { brought: [], required: [] } },
    [`/api/rooms/${ROOM_A.id}/collections`]: { status: 200, body: { collections: [] } },
  });
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });
  fireEvent.click(await within(sidebar()).findByRole("link", { name: "Product launch" }));
  const composer = await screen.findByRole("textbox", { name: "Message" });
  act(() => composer.focus());

  fireEvent.keyDown(composer, { key: "c" });
  fireEvent.keyDown(composer, { key: "k", ctrlKey: true });
  fireEvent.keyDown(field(), { key: "c" });

  expect(screen.queryByRole("dialog", { name: "New room" })).toBeNull();
  expect(composer).toHaveFocus();
});

// fails if: the sidebar does not tell the shortcuts
it("the sidebar shows the hint of each shortcut", async () => {
  renderWork();
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });

  expect(field()).toHaveAttribute("aria-keyshortcuts", "Control+K Meta+K");
  expect(within(sidebar()).getByText("Ctrl K")).toBeVisible();
  const newRoom = within(sidebar()).getByRole("button", { name: "New Room" });
  expect(newRoom).toHaveAttribute("aria-keyshortcuts", "C");
  expect(within(sidebar()).getByText("C")).toBeVisible();
});

// fails if: the search asks the API at every key, or for a single character
it("the search waits for 2 characters and asks the API once the person stops typing", async () => {
  const { api } = renderWork({ "/api/rooms/search?q=lau": NOTHING });
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });

  fireEvent.change(field(), { target: { value: "l" } });
  fireEvent.change(field(), { target: { value: "la" } });
  fireEvent.change(field(), { target: { value: "lau" } });

  await screen.findByText("No Rooms or messages match “lau” in this workspace.");
  await waitFor(() =>
    expect(api.requests.filter((request) => request.startsWith("GET /api/rooms/search"))).toEqual([
      "GET /api/rooms/search?q=lau",
    ]),
  );
});

// fails if: Ctrl+K focuses a hidden field instead of expanding the compact sidebar.
it("Ctrl+K expands the collapsed sidebar and focuses Search Work", async () => {
  renderWork();
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });
  fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  expect(screen.queryByRole("searchbox", { name: "Search Work" })).toBeNull();
  fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
  await waitFor(() => expect(screen.getByRole("searchbox", { name: "Search Work" })).toHaveFocus());
  expect(screen.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
});

// fails if: the collapsed search button opens the navigation without focusing the existing field.
it("the collapsed search control expands and focuses the existing search", async () => {
  renderWork();
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });
  fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  fireEvent.click(screen.getByRole("button", { name: "Search Work" }));
  await waitFor(() => expect(field()).toHaveFocus());
});

// fails if: Ctrl+K creates a search on Manage where the feature is unavailable.
it("Manage preserves the browser search shortcut without opening Search Work", async () => {
  window.history.replaceState(null, "", "/manage/people");
  renderApp(
    { "/api/me": SIGNED_IN, "/api/rooms": ROOMS, "/api/members": { status: 200, body: { members: [], invites: [] } } },
    "/manage/people",
  );
  await screen.findByRole("heading", { level: 1, name: "People" });
  const event = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
  fireEvent(document.body, event);
  expect(event.defaultPrevented).toBe(false);
  expect(screen.queryByRole("searchbox", { name: "Search Work" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  expect(screen.queryByRole("button", { name: "Search Work" })).toBeNull();
});

// fails if: the keyboard shortcut cannot reach Search Work while the mobile drawer is closed.
it("Ctrl+K opens the mobile drawer and focuses Search Work", async () => {
  const width = window.innerWidth;
  window.innerWidth = 390;
  try {
    renderWork();
    await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });
    expect(screen.queryByRole("searchbox", { name: "Search Work" })).toBeNull();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    await waitFor(() => expect(field()).toHaveFocus());
    expect(screen.getByRole("dialog", { name: "Sidebar" })).toBeVisible();
  } finally {
    window.innerWidth = width;
  }
});

// fails if: Search Work focuses correctly but leaves Ctrl+K to the browser as well.
it("opening Search Work consumes the browser shortcut", async () => {
  renderWork();
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });
  const event = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
  fireEvent(document.body, event);
  expect(event.defaultPrevented).toBe(true);
  expect(field()).toHaveFocus();
});

// fails if: a second search sits in the sidebar, or opening the search of messages leaves the focus on the page title
it("the one search in Work leads to the search of messages, with its cursor in the field", async () => {
  renderWork({ "/api/waiting": { status: 200, body: NO_WAITING }, "/api/rooms/search?q=launch": FOUND });
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });
  expect(within(sidebar()).queryByRole("link", { name: "Search messages" })).toBeNull();

  fireEvent.change(field(), { target: { value: "launch" } });
  fireEvent.click(await screen.findByRole("button", { name: "Search all messages, with filters" }));

  await screen.findByRole("heading", { level: 1, name: "Search messages" });
  await waitFor(() => expect(screen.getByRole("searchbox", { name: "Search messages" })).toHaveFocus());
});

// fails if: "Ask …" keeps offering an agent read before the person was taken out of its audience (ADR-0169): each
// new ask reads the agents they talk to again
it("each new Ask reads again the agents the person talks to", async () => {
  const oracle = { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e9", name: "Oracle" };
  const { api } = renderWork({
    "/api/conversations/agents": [
      { status: 200, body: { agents: [oracle] } },
      { status: 200, body: { agents: [] } },
    ],
    "/api/rooms/search?q=Ask+O": NOTHING,
    "/api/rooms/search?q=Ask%20O": NOTHING,
  });
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });

  fireEvent.change(field(), { target: { value: "Ask O" } });
  expect(await screen.findByRole("button", { name: "Ask Oracle…" })).toBeTruthy();
  fireEvent.change(field(), { target: { value: "" } });
  fireEvent.change(field(), { target: { value: "Ask O" } });

  await waitFor(() => expect(api.requests.filter((call) => call === "GET /api/conversations/agents")).toHaveLength(2));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Ask Oracle…" })).toBeNull());
});

// fails if: while the agents are read again for a new ask, the list of the previous ask still offers an agent the
// person may no longer talk to (ADR-0169, review of 2026-11-30)
it("a new Ask offers nothing from the previous list while it reads the agents again", async () => {
  const oracle = { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e9", name: "Oracle" };
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  renderWork({
    "/api/conversations/agents": [{ status: 200, body: { agents: [oracle] } }, held.promise],
    "/api/rooms/search?q=Ask+O": NOTHING,
    "/api/rooms/search?q=Ask%20O": NOTHING,
  });
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });
  fireEvent.change(field(), { target: { value: "Ask O" } });
  expect(await screen.findByRole("button", { name: "Ask Oracle…" })).toBeTruthy();
  fireEvent.change(field(), { target: { value: "" } });

  fireEvent.change(field(), { target: { value: "Ask O" } });

  expect(screen.queryByRole("button", { name: "Ask Oracle…" })).toBeNull();
  await act(async () => held.resolve({ status: 200, body: { agents: [oracle] } }));
  expect(await screen.findByRole("button", { name: "Ask Oracle…" })).toBeTruthy();
});
