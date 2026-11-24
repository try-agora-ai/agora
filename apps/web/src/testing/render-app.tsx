import { render, screen } from "@testing-library/react";
import App from "../App.tsx";
import { CallAudioContext } from "../components/agora/call-audio.tsx";
import { createApiClient } from "../lib/api.ts";
import { fakeApiFetch } from "./fake-api.ts";
import { fakeCallAudio } from "./fake-call-audio.tsx";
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
 * `live` is the tab's realtime connection, and `call` the audio of a Room's call (#1215). `container` holds this tab alone, when a test renders two of them.
 */
export function renderApp(routes: Parameters<typeof fakeApiFetch>[0], path = "/") {
  // ADR-0086: every Work reads the person's conversations; a test about them scripts its own.
  // Launch pack (ADR-0121): an Owner reads the first run; a workspace from before it has none (404).
  const api = fakeApiFetch({
    "/api/conversations": { status: 200, body: { conversations: [] } },
    // ADR-0135: every Work reads the person's direct messages too.
    "/api/direct-messages": { status: 200, body: { directMessages: [] } },
    "/api/onboarding": {
      status: 404,
      body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" },
    },
    // #1232: Send feedback is offered only where the API has the team's address; a test about it scripts its own.
    "/api/feedback": {
      status: 404,
      body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" },
    },
    // #1351 (ADR-0160): an Owner and a Manager read the share of the cycle's credits; a test about the band scripts its own.
    "/api/billing/warning": { status: 200, body: { threshold: null } },
    ...routes,
  });
  const visited: string[] = [];
  const live = fakeRealtime();
  const call = fakeCallAudio();
  const url = new URL(path, "http://web.test");
  const { container, unmount } = render(
    <CallAudioContext value={call.CallAudio}>
      <App
        client={createApiClient({ fetch: api.fetch, progressFetch: api.progressFetch })}
        realtime={live.realtime}
        location={{ pathname: url.pathname, search: url.search, hash: url.hash }}
        navigate={(to) => visited.push(to)}
      />
    </CallAudioContext>,
  );
  return { api, visited, live, call, container, unmount };
}
