import { render, screen } from "@testing-library/react";
import App from "../App.tsx";
import { createApiClient } from "../lib/api.ts";
import { fakeApiFetch } from "./fake-api.ts";
import { fakeRealtime } from "./fake-event-source.ts";

export const USER = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
export const WORKSPACE = {
  id: "workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5",
  name: "Acme",
  slug: "acme-1a2b3c",
};
export const SIGNED_IN = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "owner" } } };
export const NO_ROOMS = { status: 200, body: { rooms: [] } };

export const ROOM_A = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
  name: "Product launch",
  createdAt: "2026-10-02T10:00:00.000Z",
};
export const ROOM_B = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2",
  name: "Design team",
  createdAt: "2026-10-01T10:00:00.000Z",
};
export const ROOM_NEW = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c3",
  name: "Launch plan",
  createdAt: "2026-10-03T10:00:00.000Z",
};
export const ROOMS = { status: 200, body: { rooms: [ROOM_A, ROOM_B] } };
export const roomDetail = (room: typeof ROOM_A) => ({
  status: 200,
  body: { ...room, members: [{ userId: USER.id, name: USER.name, role: "admin" }] },
});
export const NO_EVENTS = { status: 200, body: { events: [], lastSeq: 0 } };

export const sidebar = () => screen.getByRole("navigation", { name: "Sidebar" });

/**
 * The whole app at `path`, with the API faked at the network edge; `visited` collects full-page navigations and
 * `live` is the tab's realtime connection. `directSignIn` stands for a development build, which asks the API for
 * the people one can sign in as.
 */
export function renderApp(routes: Parameters<typeof fakeApiFetch>[0], path = "/", { directSignIn = false } = {}) {
  const api = fakeApiFetch(routes);
  const visited: string[] = [];
  const live = fakeRealtime();
  const url = new URL(path, "http://web.test");
  render(
    <App
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      location={{ pathname: url.pathname, search: url.search }}
      navigate={(to) => visited.push(to)}
      directSignIn={directSignIn}
    />,
  );
  return { api, visited, live };
}
