import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_EVENTS, ROOM_A, ROOMS, renderApp, roomDetail, SIGNED_IN } from "@/testing/render-app.tsx";

// fails if: going Back from a step of Room settings leaves its readings alive until the Room closes
it.each([
  { name: "Add agent", step: "Add agents", paths: ["/api/agents"], count: 3 },
  {
    name: "Add people",
    step: "Add people",
    paths: [`/api/rooms/${ROOM_A.id}/candidates`, `/api/rooms/${ROOM_A.id}/collections`],
    count: 6,
  },
  {
    name: "Add Collection",
    step: "Add Collections",
    paths: [`/api/rooms/${ROOM_A.id}/collections/linkable`],
    count: 3,
  },
])(
  "opening $name and going Back three times leaves no candidate reading alive",
  async ({ name, step, paths, count }) => {
    const { api } = renderApp(
      {
        "/api/me": SIGNED_IN,
        "/api/rooms": ROOMS,
        [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
        [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
        [`/api/rooms/${ROOM_A.id}/runs/attention`]: { status: 200, body: { runs: [] } },
        [`/api/rooms/${ROOM_A.id}/collections`]: { status: 200, body: { collections: [] } },
        ...Object.fromEntries(paths.map((path) => [path, Promise.withResolvers<never>().promise])),
      },
      `/rooms/${ROOM_A.id}`,
    );
    await screen.findByRole("button", { name: "Add agent" });
    fireEvent.click(screen.getByRole("button", { description: "Open Room details" }));
    const panel = screen.getByRole("complementary", { name: "Room details" });
    fireEvent.click(
      within(panel).getByRole("button", {
        name: name === "Add agent" ? "Agents" : name === "Add Collection" ? "Collections" : "People",
      }),
    );
    // Only what the steps read counts: the panel reads the Room's Collections for itself while it is open, and the empty
    // Room reads the agents for Create your first agent (#647).
    await act(async () => undefined);
    const before = api.signals.length;
    const readings = () =>
      api.signals.filter((_, index) => index >= before && paths.some((path) => api.requests[index] === `GET ${path}`));

    for (let opening = 0; opening < 3; opening++) {
      fireEvent.click(within(panel).getByRole("button", { name }));
      const opened = within(panel).getByRole("region", { name: `${step} to Product launch` });
      expect(readings().at(-1)?.aborted).toBe(false);
      fireEvent.click(within(opened).getByRole("button", { name: "Back" }));
      await act(async () => undefined);
    }

    expect(readings()).toHaveLength(count);
    expect(readings().filter((signal) => !signal.aborted)).toHaveLength(0);
    expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
  },
);
