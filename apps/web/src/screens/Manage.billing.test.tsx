import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { renderApp, SIGNED_IN, sidebar, USER, WORKSPACE } from "../testing/render-app.tsx";

// #1340: Manage → Billing, only for Owners, in a chunk of its own.

const INTERNAL = {
  plan: "internal",
  status: "active",
  cycle: null,
  pastDueSince: null,
  credits: {
    availableMillicredits: 0,
    reservedMillicredits: 0,
    cycleGrantedMillicredits: 0,
    cycleUsedMillicredits: 0,
    coversNewRun: true,
  },
  grants: [],
  storage: { storedFileBytes: 0, storedFileBytesLimit: null, indexedChunks: 0, indexedChunksLimit: null },
  payments: null,
};

// fails if: Manage does not lead an Owner to Billing, at its address, or marks another page
it("Manage leads an Owner to Billing", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/members": { status: 200, body: { members: [], invites: [] } },
      "/api/billing": { status: 200, body: INTERNAL },
    },
    "/manage/members",
  );
  expect(await screen.findByRole("heading", { level: 1, name: "People" })).toBeVisible();

  fireEvent.click(await within(sidebar()).findByRole("link", { name: "Billing" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Billing" })).toBeVisible();
  expect(window.location.pathname).toBe("/manage/billing");
  expect(within(sidebar()).getByRole("link", { name: "Billing" })).toHaveAttribute("aria-current", "page");
  expect(await screen.findByRole("region", { name: "Plan" })).toHaveTextContent("No plan");
});

// fails if: a Manager is offered Billing, or reaches it by its address instead of People
it("a Manager is not offered Billing and gets People at its address", async () => {
  const asManager = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "manager" } } };
  renderApp(
    {
      "/api/me": asManager,
      "/api/rooms": { status: 200, body: { rooms: [] } },
      "/api/members": { status: 200, body: { members: [], invites: [] } },
    },
    "/manage/billing",
  );

  expect(await screen.findByRole("heading", { level: 1, name: "People" })).toBeVisible();
  expect(within(sidebar()).queryByRole("link", { name: "Billing" })).toBeNull();
  expect(screen.queryByRole("heading", { level: 1, name: "Billing" })).toBeNull();
});
