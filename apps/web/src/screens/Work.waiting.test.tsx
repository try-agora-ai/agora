import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar } from "../testing/render-app.tsx";

// ADR-0126: "Waiting on you" in Work: its link in the sidebar with the count of what needs the person (updates are
// not counted), and its page, whose "Mark all read" reads each Room with updates up to its last seq.

const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const DARA = { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Dara" };
const update = {
  roomId: ROOM,
  roomName: "weekly-sync",
  lastSeq: 14,
  firstUnreadSeq: 9,
  unread: 2,
  count: 2,
  people: ["Bea"],
  story: [{ name: "Bea", text: "@Ada can you check?" }],
  lastAt: new Date().toISOString(),
};
const failure = {
  roomId: ROOM,
  roomName: "weekly-sync",
  agent: DARA,
  status: "failed",
  runId: RUN,
  count: 2,
  lastAt: new Date().toISOString(),
};
const WAITING = {
  status: 200,
  body: {
    approvals: [],
    agentsWaiting: [],
    failures: [failure],
    mentions: [],
    updates: [update],
    needsYou: 1,
    updatesSinceYouLeft: 2,
  },
};
const READ = { status: 200, body: { ...WAITING.body, updates: [{ ...update, unread: 0 }], updatesSinceYouLeft: 0 } };

// fails if: the sidebar counts updates, the page does not show what needs the person, or "Mark all read" and "Retry"
// do not reach the Room's read marker and the run
it("counts only what needs the person in the sidebar, and marks all read and retries from its page", async () => {
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "/api/waiting": [WAITING, WAITING, WAITING, READ, READ, READ],
    "/api/push": { status: 200, body: { available: false } },
    [`POST /api/rooms/${ROOM}/read`]: { status: 204, body: null },
    [`POST /api/rooms/${ROOM}/runs/${RUN}/retry`]: { status: 201, body: { runId: RUN } },
  });
  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();
  const link = await within(sidebar()).findByRole("link", { name: /^Waiting on you\s*1\s*waiting$/ });

  fireEvent.click(link);
  expect(await screen.findByRole("heading", { name: "Waiting on you", level: 1 })).toBeTruthy();
  expect(await screen.findByText(/Dara couldn't respond 2× in #weekly-sync/)).toBeTruthy();
  expect(screen.getByRole("button", { name: /#weekly-sync/ })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${ROOM}/read`));
  const marked = api.bodies.find((body) => typeof body === "object" && body !== null && "seq" in body);
  expect(marked).toEqual({ seq: 14 });

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${ROOM}/runs/${RUN}/retry`));
});
