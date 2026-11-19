import { screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { NO_EVENTS, ROOMS, renderApp, SIGNED_IN, USER } from "@/testing/render-app.tsx";

// ADR-0135: a direct message opens at a Room's address and reads as one: the other person's name in the header, and no
// Room details nor People, also when the list leaves it out (the other's, still empty) and it is opened by its address.

const DIRECT = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const BEA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Bea Souza" };
const DETAIL = {
  status: 200,
  body: {
    id: DIRECT,
    name: "",
    createdAt: "2026-11-19T10:00:00.000Z",
    members: [
      { userId: BEA.id, name: BEA.name, role: "member" },
      { userId: USER.id, name: USER.name, role: "member" },
    ],
  },
};
const SUMMARY = { id: DIRECT, with: BEA, lastActivityAt: "2026-11-19T10:00:00.000Z", unread: 0 };

beforeEach(() => window.history.replaceState(null, "", "/"));

// fails if: a direct message the list leaves out, opened by its address, shows a Room without a name or its details,
// or the People panel the address asks for
it("a direct message opened by its address, outside the list, shows the other's name and no People", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${DIRECT}`]: DETAIL,
      [`/api/rooms/${DIRECT}/events`]: NO_EVENTS,
      [`/api/direct-messages/${DIRECT}`]: { status: 200, body: SUMMARY },
    },
    `/rooms/${DIRECT}?panel=settings&section=people`,
  );
  window.history.replaceState(null, "", `/rooms/${DIRECT}?panel=settings&section=people`);

  expect(await screen.findByRole("heading", { name: BEA.name, level: 1 })).toBeInTheDocument();
  expect(api.requests).toContain(`GET /api/direct-messages/${DIRECT}`);
  expect(screen.queryByRole("button", { description: "Open Room details" })).toBeNull();
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Room details" })).toBeNull());
});
