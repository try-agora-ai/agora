import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
import { ROOMS, renderApp, SIGNED_IN, sidebar } from "../testing/render-app.tsx";

// #900: the history of the personal chat stays out of Work until the next delivery of #801 turns it on.

const A = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  title: "Plan the launch",
  createdAt: "2026-10-05T10:00:00.000Z",
};
const LIST = { status: 200, body: { conversations: [A] } };
const base = { "/api/me": SIGNED_IN, "/api/rooms": ROOMS, "/api/conversations": LIST };

beforeEach(() => window.history.replaceState(null, "", "/"));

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
  expect(within(navigation).getByRole("link", { name: "New conversation" })).not.toHaveAttribute("aria-current");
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
