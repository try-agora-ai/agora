import { fireEvent, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, USER, WORKSPACE } from "../testing/render-app.tsx";

// #1351 (ADR-0160): the band of the cycle's credits. 100% in all of Work for an Owner and a Manager; 50 and 80% only in
// Manage, for an Owner. Who sees it at which share is decided by `showsCreditBand` (workspace-role.test.ts); here, what
// the band says and where it leads.

const band = () => screen.queryByRole("status", { name: "Credits" });
const warning = (threshold: 50 | 80 | 100 | null) => ({ status: 200, body: { threshold } });
const as = (role: "manager" | "member") => ({ status: 200, body: { user: USER, workspace: { ...WORKSPACE, role } } });
const PEOPLE = { status: 200, body: { members: [], invites: [] } };

// fails if: an Owner at 100% is not told in Work, or is not led to Billing
it("an Owner sees the band in Work at 100%, with Go to Billing", async () => {
  const { visited } = renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "/api/billing/warning": warning(100) });
  expect(await screen.findByRole("status", { name: "Credits" })).toHaveTextContent(
    "This workspace has used all of this cycle's credits. Agents don't start new requests when no credits are left.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Go to Billing" }));
  expect(window.location.pathname).toBe("/manage/billing");
  expect(visited).toEqual([]);
});

// fails if: an Owner in Manage is not told of 80%
it("an Owner sees the band at 80% in Manage", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/members": PEOPLE, "/api/billing/warning": warning(80) }, "/manage/members");
  expect(await screen.findByRole("status", { name: "Credits" })).toHaveTextContent(
    "This workspace has used 80% of this cycle's credits. Agents stop starting new requests when the credits run out.",
  );
});

// fails if: a Manager misses 100%, or is not offered Billing, which they see (#1378)
it("a Manager sees the band at 100% with Go to Billing", async () => {
  renderApp(
    { "/api/me": as("manager"), "/api/members": PEOPLE, "/api/billing/warning": warning(100) },
    "/manage/members",
  );
  expect(await screen.findByRole("status", { name: "Credits" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Go to Billing" })).toBeVisible();
});

// fails if: a member's Work asks for the share, which the API refuses them
it("a member's Work never reads the share of the credits", async () => {
  const { api } = renderApp({ "/api/me": as("member"), "/api/rooms": NO_ROOMS });
  await screen.findByRole("navigation", { name: "Sidebar" });

  expect(api.requests.some((request) => request.includes("/api/billing/warning"))).toBe(false);
  expect(band()).toBeNull();
});
