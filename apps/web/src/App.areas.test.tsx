import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NO_ROOMS, SIGNED_IN, sidebar } from "./testing/render-app.tsx";

// #457: Work is a chunk of its own, and #474 Manage comes with it, in its shell: going to Manage waits on no chunk.

// fails if: opening Manage waits on a chunk, hiding the sidebar or showing a blank page or a skeleton before People
it("an Owner who opens Manage gets People at once, beside Work's sidebar", async () => {
  // A module graph of its own, so no area is in yet: the setup loads them all for the other tests.
  vi.resetModules();
  const [{ default: App }, { createApiClient }, { fakeApiFetch }, { fakeRealtime }] = await Promise.all([
    import("./App.tsx"),
    import("./lib/api.ts"),
    import("./testing/fake-api.ts"),
    import("./testing/fake-event-source.ts"),
  ]);
  const api = fakeApiFetch({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "/api/members": new Promise(() => undefined),
  });
  render(
    <App
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      location={{ pathname: "/", search: "" }}
      navigate={() => undefined}
    />,
  );
  await screen.findByRole("list", { name: "Rooms" });

  fireEvent.click(within(sidebar()).getByRole("button", { name: "Manage" }));

  expect(screen.queryByRole("navigation", { name: "Sidebar" })).not.toBeNull();
  expect(screen.getByRole("heading", { level: 1, name: "People" })).toBeVisible();
  expect(screen.queryByRole("heading", { level: 1, name: "Work" })).toBeNull();
});
