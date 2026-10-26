import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NO_ROOMS, SIGNED_IN, sidebar } from "./testing/render-app.tsx";

// #457: Work and each page of Manage are chunks of their own. Going to one whose chunk is still on its way keeps the
// screen the person is on, sidebar and header, until it arrives.

// fails if: opening an area before its chunk is in hides the sidebar and the header, leaving a blank page or a skeleton
it("an Owner who opens Manage before its chunk is in keeps Work's sidebar and header until Members shows", async () => {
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
  expect(screen.queryByRole("heading", { level: 1, name: "Work" })).not.toBeNull();
  expect(await screen.findByRole("heading", { name: "Members" })).toBeVisible();
  expect(screen.queryByRole("heading", { level: 1, name: "Work" })).toBeNull();
});
