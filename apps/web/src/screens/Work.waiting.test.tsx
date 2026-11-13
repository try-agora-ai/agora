import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar } from "../testing/render-app.tsx";

// ADR-0126: "Waiting on you" in Work: its link in the sidebar with the count of what was not seen, and its page.

const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const WAITING = {
  status: 200,
  body: {
    approvals: [],
    agentsWaiting: [],
    mentions: [
      {
        roomId: ROOM,
        roomName: "weekly-sync",
        seq: 9,
        author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5", name: "Bea" },
        snippet: "@Ada can you check?",
        createdAt: "2026-11-13T09:00:00.000Z",
        unread: true,
      },
    ],
    finishedRuns: [],
    unread: 1,
  },
};

// fails if: the sidebar does not count what waits on the person, or the page does not show it
it("counts what waits on the person in the sidebar and lists it on its page", async () => {
  renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "/api/waiting": [WAITING, WAITING, WAITING],
    "/api/push": { status: 200, body: { available: false } },
  });
  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();
  const link = await within(sidebar()).findByRole("link", { name: /^Waiting on you\s*1\s*waiting$/ });

  fireEvent.click(link);
  expect(await screen.findByRole("heading", { name: "Waiting on you", level: 1 })).toBeTruthy();
  expect(await screen.findByRole("button", { name: /Bea mentioned you in #weekly-sync/ })).toBeTruthy();
});
