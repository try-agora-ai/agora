import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_EVENTS, ROOM_A, ROOMS, renderApp, roomDetail, SIGNED_IN } from "@/testing/render-app.tsx";

// fails if: closing a dialog leaves its readings alive until the Room closes
it.each([
  { name: "Add agent", paths: ["/api/agents"], count: 3 },
  {
    name: "Add people",
    paths: [`/api/rooms/${ROOM_A.id}/candidates`, `/api/rooms/${ROOM_A.id}/collections`],
    count: 6,
  },
  { name: "Add Collection", paths: [`/api/rooms/${ROOM_A.id}/collections/linkable`], count: 3 },
])("opening and closing $name three times leaves no candidate reading alive", async ({ name, paths, count }) => {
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
  if (name === "Add Collection") fireEvent.click(screen.getByRole("button", { name: "Room settings" }));
  // #647: from here on, so the empty Room's own reading of the agents (Create your first agent) is not one of the dialog's.
  const start = api.requests.length;
  const readings = () =>
    api.signals.filter((_, index) => index >= start && paths.some((path) => api.requests[index] === `GET ${path}`));

  for (let opening = 0; opening < 3; opening++) {
    fireEvent.click(screen.getByRole("button", { name }));
    const dialog = screen.getByRole("dialog", {
      name: name === "Add Collection" ? "Add Collections to Product launch" : name,
    });
    expect(readings().at(-1)?.aborted).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await act(async () => undefined);
  }

  expect(readings()).toHaveLength(count);
  expect(readings().filter((signal) => !signal.aborted)).toHaveLength(0);
  expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
});
