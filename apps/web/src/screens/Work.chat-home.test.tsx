import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { rememberLastRoom } from "@/lib/last-room.ts";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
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
  WORKSPACE,
} from "../testing/render-app.tsx";

// #900: the history of the personal chat stays out of Work until the next delivery of #801 turns it on.

const A = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  title: "Plan the launch",
  createdAt: "2026-10-05T10:00:00.000Z",
};
const LIST = { status: 200, body: { conversations: [A] } };
const base = { "/api/me": SIGNED_IN, "/api/rooms": ROOMS, "/api/conversations": LIST };

beforeEach(() => {
  vi.stubEnv("VITE_PERSONAL_CHAT", "false");
  window.history.replaceState(null, "", "/");
});

// fails if: this delivery changes Work for anyone: a new reading, a new link or a section with nowhere to go
it("Work stays as it was while the personal chat is off", async () => {
  const { api } = renderApp(base);
  await within(await screen.findByRole("navigation", { name: "Sidebar" })).findByRole("link", { name: "Design team" });
  expect(api.requests).not.toContain("GET /api/conversations");
  expect(within(sidebar()).queryByRole("list", { name: "Conversations" })).toBeNull();
  expect(within(sidebar()).queryByRole("link", { name: "New conversation" })).toBeNull();
});

const on = () => vi.stubEnv("VITE_PERSONAL_CHAT", "true");

it("with the personal chat on, Work shows the history and its links lead to their addresses", async () => {
  on();
  renderApp(base);
  const navigation = await screen.findByRole("navigation", { name: "Sidebar" });
  const link = await within(navigation).findByRole("link", { name: "Plan the launch" });
  expect(link).not.toHaveAttribute("aria-current");
  expect(within(navigation).getByRole("link", { name: "New conversation" })).toHaveAttribute("aria-current", "page");
  fireEvent.click(link);
  await waitFor(() => expect(window.location.pathname).toBe(`/conversations/${A.id}`));
  expect(within(navigation).getByRole("link", { name: "Plan the launch" })).toHaveAttribute("aria-current", "page");
  fireEvent.click(within(navigation).getByRole("link", { name: "New conversation" }));
  await waitFor(() => expect(window.location.pathname).toBe("/conversations"));
  expect(within(navigation).getByRole("link", { name: "New conversation" })).toHaveAttribute("aria-current", "page");
});

// fails if: deleting the open conversation stays at its address
it("deleting the open conversation leaves its address", async () => {
  on();
  window.history.replaceState(null, "", `/conversations/${A.id}`);
  renderApp({ ...base, [`DELETE /api/conversations/${A.id}`]: { status: 204, body: null } }, `/conversations/${A.id}`);
  fireEvent.keyDown(await screen.findByRole("button", { name: "Actions for Plan the launch" }), { key: "Enter" });
  fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Delete" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(window.location.pathname).toBe("/conversations"));
});

// fails if: the history is read in Library or Manage, where it does not show
it("the history is read in Work only, and again on coming back", async () => {
  on();
  const { api } = renderApp({
    ...base,
    "/api/agents": { status: 200, body: { agents: [], canCreate: false } },
    "/api/agents/models": { status: 200, body: { models: [] } },
    "/api/members": { status: 200, body: { members: [], invites: [] } },
  });
  await screen.findByRole("link", { name: "Plan the launch" });
  await openSidebarArea("Library");
  await screen.findByRole("searchbox", { name: "Search agents" });
  expect(api.requests.filter((request) => request === "GET /api/conversations")).toHaveLength(1);
  await openSidebarArea("Manage");
  await screen.findByRole("heading", { name: "People", level: 1 });
  expect(api.requests.filter((request) => request === "GET /api/conversations")).toHaveLength(1);
  await openSidebarArea("Work");
  await waitFor(() => expect(api.requests.filter((request) => request === "GET /api/conversations")).toHaveLength(2));
});

it("a history that could not be read says the app's words", async () => {
  on();
  renderApp({ ...base, "/api/conversations": { status: 500, body: {} } });
  const navigation = await screen.findByRole("navigation", { name: "Sidebar" });
  expect(await within(navigation).findByText("Agora couldn't load this.")).toBeVisible();
});

it("a session that ended reading the history signs out", async () => {
  on();
  renderApp({ ...base, "/api/conversations": { status: 401, body: {} } });
  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
});

it("the history is not read at an address of Library, even with the personal chat on", async () => {
  on();
  const { api } = renderApp(
    {
      ...base,
      "/api/agents": { status: 200, body: { agents: [], canCreate: false } },
      "/api/agents/models": { status: 200, body: { models: [] } },
    },
    "/library/agents",
  );
  await screen.findByRole("searchbox", { name: "Search agents" });
  expect(api.requests).not.toContain("GET /api/conversations");
});

// fails if (review of #900): a Delete that ends after the person left Work breaks looking for a link no longer on the page
it("a Delete that ends after the person went to Library ends quietly, leaving the focus where it is", async () => {
  on();
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const B = { ...A, id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2", title: "Older question" };
  const { api } = renderApp({
    ...base,
    "/api/conversations": { status: 200, body: { conversations: [A, B] } },
    "/api/agents": { status: 200, body: { agents: [], canCreate: false } },
    "/api/agents/models": { status: 200, body: { models: [] } },
    [`DELETE /api/conversations/${B.id}`]: held.promise,
  });
  fireEvent.keyDown(await screen.findByRole("button", { name: "Actions for Older question" }), { key: "Enter" });
  fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Delete" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(api.requests).toContain(`DELETE /api/conversations/${B.id}`));
  act(() => {
    window.history.pushState(null, "", "/library/agents");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  const search = await screen.findByRole("searchbox", { name: "Search agents" });
  await act(async () => held.resolve({ status: 204, body: null }));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(search).toBeVisible();
  expect(document.querySelector('a[href="/conversations"]')).toBeNull();
});

// fails if (founder's decision of 2026-11-05): with the chat on, Work opens or reads a Room, even one the browser remembers
it.each(["/", "/conversations"])("with the chat on, %s is the chat's home, and never a Room", async (path) => {
  on();
  window.history.replaceState(null, "", path);
  rememberLastRoom(USER.id, WORKSPACE.id, ROOM_B.id);
  const { api, live } = renderApp(base, path);
  expect(await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" })).toBeVisible();
  expect(window.location.pathname).toBe(path);
  expect(screen.queryByRole("heading", { name: /Choose a Room|No Rooms yet/ })).toBeNull();
  const navigation = await screen.findByRole("navigation", { name: "Sidebar" });
  expect(within(navigation).getByRole("link", { name: "New conversation" })).toHaveAttribute("aria-current", "page");
  await within(navigation).findByRole("link", { name: "Design team" });
  expect(api.requests.filter((request) => request.startsWith("GET /api/rooms/"))).toEqual([]);
  expect(live.opened).toHaveLength(0);
});

// fails if: the last Room stops reopening for everyone before the chat opens
it("with the chat off, Work still reopens the last Room, and shows no home", async () => {
  rememberLastRoom(USER.id, WORKSPACE.id, ROOM_B.id);
  const { api } = renderApp({
    ...base,
    [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
    [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
  });
  expect(await screen.findByRole("heading", { level: 1, name: ROOM_B.name })).toBeVisible();
  expect(api.requests).toContain(`GET /api/rooms/${ROOM_B.id}`);
  expect(screen.queryByText("What are we working on, Ada?")).toBeNull();
});

// fails if: Rooms stop opening by a click from the home, or coming back to Work reopens the Room
it("from the home, a Room opens by a click, and the Work area leads back to the home", async () => {
  on();
  rememberLastRoom(USER.id, WORKSPACE.id, ROOM_B.id);
  const { api } = renderApp({
    ...base,
    [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
    [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    "/api/agents": { status: 200, body: { agents: [], canCreate: false } },
    "/api/agents/models": { status: 200, body: { models: [] } },
  });
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });
  fireEvent.click(await within(sidebar()).findByRole("link", { name: ROOM_A.name }));
  expect(await screen.findByRole("heading", { level: 1, name: ROOM_A.name })).toBeVisible();
  expect(screen.queryByText("What are we working on, Ada?")).toBeNull();
  await openSidebarArea("Library");
  await screen.findByRole("searchbox", { name: "Search agents" });
  await openSidebarArea("Work");
  expect(await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" })).toBeVisible();
  expect(api.requests.filter((request) => request === `GET /api/rooms/${ROOM_A.id}`)).toHaveLength(1);
  expect(api.requests).not.toContain(`GET /api/rooms/${ROOM_B.id}`);
});

// fails if: a conversation's address takes the home's place, or it shows there, before its own screen exists
it("the address of a conversation is not the home", async () => {
  on();
  window.history.replaceState(null, "", `/conversations/${A.id}`);
  renderApp(base, `/conversations/${A.id}`);
  await screen.findByRole("link", { name: "Plan the launch" });
  expect(screen.queryByText("What are we working on, Ada?")).toBeNull();
  expect(screen.getByRole("link", { name: "New conversation" })).not.toHaveAttribute("aria-current");
});

// fails if: the first message creates no conversation with its title, leaves it out of the history, or stays on the home
it("the first message starts the conversation, first in the history, at its address", async () => {
  on();
  const created = { ...A, id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d9", title: "Summarize this week" };
  const { api } = renderApp({ ...base, "POST /api/conversations": { status: 201, body: created } });
  fireEvent.change(await screen.findByRole("textbox", { name: "Message" }), {
    target: { value: "Summarize this week\nand next" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(window.location.pathname).toBe(`/conversations/${created.id}`));
  expect(api.bodies).toEqual([{ title: "Summarize this week" }]);
  expect(
    within(within(sidebar()).getByRole("list", { name: "Conversations" }))
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Summarize this week", "Plan the launch"]);
});

// fails if (#647): a workspace without agents loses its way to the first one with the empty states of the home
it("the home offers Create your first agent, and it leads there", async () => {
  on();
  renderApp({
    ...base,
    "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
    "/api/agents/models": { status: 200, body: { models: [] } },
    "/api/agents/tools": { status: 200, body: { tools: [] } },
    "/api/agents/skills": { status: 200, body: { skills: [] } },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Create your first agent" }));
  await waitFor(() => expect(window.location.pathname).toBe("/library/agents/new"));
});

// fails if: a session that ended on the home is not noticed, or the banner of the connection has no place there
it("a session that ended starting a conversation leaves the home for the sign-in page", async () => {
  on();
  renderApp({ ...base, "POST /api/conversations": { status: 401, body: {} } });
  fireEvent.change(await screen.findByRole("textbox", { name: "Message" }), { target: { value: "Hello" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
});

// fails if: Work's empty state shows over a Room, over Manage or beside the home, or a Room that could not be read says nothing
it("Work's own empty page shows only where it has something to say", async () => {
  on();
  const { unmount } = renderApp(
    {
      ...base,
      [`/api/rooms/${ROOM_A.id}`]: { status: 500, body: {} },
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await within(await screen.findByRole("main")).findByText("Agora couldn't load this.")).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "Work" })).toBeVisible();
  unmount();

  const room = renderApp(
    {
      ...base,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("heading", { level: 1, name: ROOM_A.name });
  expect(screen.queryByRole("heading", { level: 1, name: "Work" })).toBeNull();
  room.unmount();

  const manage = renderApp(
    { ...base, "/api/members": { status: 200, body: { members: [], invites: [] } } },
    "/manage/people",
  );
  await screen.findByRole("heading", { level: 1, name: "People" });
  expect(screen.queryByRole("heading", { level: 1, name: "Work" })).toBeNull();
  manage.unmount();

  renderApp(
    {
      ...base,
      "/api/agents": { status: 200, body: { agents: [], canCreate: false } },
      "/api/agents/models": { status: 200, body: { models: [] } },
    },
    "/library/agents",
  );
  await screen.findByRole("searchbox", { name: "Search agents" });
  expect(screen.queryByRole("heading", { level: 1, name: "Work" })).toBeNull();
  expect(screen.queryByText("What are we working on, Ada?")).toBeNull();
});

it("with the chat off, the home's address reads a remembered Room's empty page as before, not the home", async () => {
  renderApp({ ...base, "/api/rooms": ROOMS });
  expect(await screen.findByRole("heading", { level: 2, name: "Choose a Room" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "Work" })).toBeVisible();
});

it.each(["/conversations", `/conversations/${A.id}`])(
  "with the chat off, %s still reopens the remembered Room",
  async (path) => {
    rememberLastRoom(USER.id, WORKSPACE.id, ROOM_B.id);
    const { api } = renderApp(
      {
        ...base,
        [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
        [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
      },
      path,
    );
    expect(await screen.findByRole("heading", { level: 1, name: ROOM_B.name })).toBeVisible();
    expect(api.requests).toContain(`GET /api/rooms/${ROOM_B.id}`);
    expect(api.requests).not.toContain(`GET /api/conversations/${A.id}`);
    expect(screen.queryByText("What are we working on, Ada?")).toBeNull();
  },
);
