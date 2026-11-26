import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { renderApp, SIGNED_IN, sidebar, USER, WORKSPACE } from "../testing/render-app.tsx";

// #1340: Manage → Billing, for Owners and (#1378) Managers, in a chunk of its own.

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
  canManagePayments: true,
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

// fails if: a Manager is not offered Billing, or is sent to People at its address (#1378)
it("a Manager is offered Billing and reaches it at its address", async () => {
  const asManager = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "manager" } } };
  renderApp(
    {
      "/api/me": asManager,
      "/api/rooms": { status: 200, body: { rooms: [] } },
      "/api/billing": { status: 200, body: { ...INTERNAL, canManagePayments: false } },
    },
    "/manage/billing",
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Billing" })).toBeVisible();
  expect(window.location.pathname).toBe("/manage/billing");
  expect(within(sidebar()).getByRole("link", { name: "Billing" })).toHaveAttribute("aria-current", "page");
  expect(await screen.findByRole("region", { name: "Plan" })).toHaveTextContent("No plan");
});
