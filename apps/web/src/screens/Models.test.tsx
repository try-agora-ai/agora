import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar } from "@/testing/render-app.tsx";

// #950: fails if: Models is not in Manage's sidebar, or opening it does not reach its address and page
it("an Owner opens Models from Manage", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/rooms/all": { status: 200, body: { rooms: [] } },
      "/api/models": { status: 200, body: { providers: [], defaultModelId: null, defaultModelChosen: false } },
    },
    "/manage/rooms",
  );
  await screen.findByRole("heading", { level: 1, name: "All rooms" });

  fireEvent.click(within(sidebar()).getByRole("link", { name: "Models" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Models" })).toBeVisible();
  expect(window.location.pathname).toBe("/manage/models");
});
