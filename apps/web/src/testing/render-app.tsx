import { render, screen } from "@testing-library/react";
import App from "../App.tsx";
import { createApiClient } from "../lib/api.ts";
import { fakeApiFetch } from "./fake-api.ts";
import { fakeRealtime } from "./fake-event-source.ts";

export {
  NO_EVENTS,
  NO_ROOMS,
  ROOM_A,
  ROOM_B,
  ROOM_NEW,
  ROOMS,
  roomDetail,
  SIGNED_IN,
  USER,
  WORKSPACE,
} from "./web-fixtures.ts";

export const sidebar = () => screen.getByRole("navigation", { name: "Sidebar" });

/**
 * The whole app at `path`, with the API faked at the network edge; `visited` collects full-page navigations and
 * `live` is the tab's realtime connection. `container` holds this tab alone, when a test renders two of them.
 */
export function renderApp(routes: Parameters<typeof fakeApiFetch>[0], path = "/") {
  // ADR-0086: the enabled personal chat reads the person's conversations; tests about them script their own.
  const api = fakeApiFetch({ "/api/conversations": { status: 200, body: { conversations: [] } }, ...routes });
  const visited: string[] = [];
  const live = fakeRealtime();
  const url = new URL(path, "http://web.test");
  const { container, unmount } = render(
    <App
      client={createApiClient({ fetch: api.fetch, progressFetch: api.progressFetch })}
      realtime={live.realtime}
      location={{ pathname: url.pathname, search: url.search, hash: url.hash }}
      navigate={(to) => visited.push(to)}
    />,
  );
  return { api, visited, live, container, unmount };
}
