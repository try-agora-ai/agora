import { GovernanceBody } from "@agora/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar } from "@/testing/render-app.tsx";
import { writes } from "@/testing/requests.ts";

const GOVERNANCE = "/api/governance";
const PATH = "/manage/governance";
const governance = (agentCreation: "everyone" | "owners") => ({ status: 200, body: { agentCreation } });

const UNAUTHENTICATED = {
  status: 401,
  body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
};

const choice = (name: RegExp) => screen.findByRole("radio", { name });

// fails if: Governance is not in Manage's sidebar, or does not show which "Who can create agents" the workspace has
it("an Owner opens Governance from Manage and sees who can create agents", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/rooms/all": { status: 200, body: { rooms: [] } },
      [GOVERNANCE]: governance("owners"),
    },
    "/manage/rooms",
  );
  await screen.findByRole("heading", { level: 1, name: "All rooms" });

  fireEvent.click(within(sidebar()).getByRole("link", { name: "Governance" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Governance" })).toBeVisible();
  expect(screen.getByRole("radiogroup", { name: "Who can create agents" })).toBeVisible();
  expect(await choice(/^Owners only/)).toBeChecked();
  expect(screen.getByRole("radio", { name: /^Everyone/ })).not.toBeChecked();
  expect(window.location.pathname).toBe(PATH);
});

// fails if: choosing an option does not send it to the API, or the page does not show what the API answered
it("choosing Owners only sends it and shows it chosen", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: governance("everyone"),
      [`PUT ${GOVERNANCE}`]: governance("owners"),
    },
    PATH,
  );
  expect(await choice(/^Everyone/)).toBeChecked();

  fireEvent.click(screen.getByRole("radio", { name: /^Owners only/ }));

  await waitFor(() => expect(screen.getByRole("radio", { name: /^Owners only/ })).toBeChecked());
  expect(writes(api.requests)).toEqual([`PUT ${GOVERNANCE}`]);
  expect(api.bodies.map((body) => GovernanceBody.parse(body))).toEqual([{ agentCreation: "owners" }]);
});

// fails if: a change that fails says nothing, or leaves chosen what the workspace does not have
it("a change that fails says why and keeps the option the workspace has", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: governance("everyone"),
      [`PUT ${GOVERNANCE}`]: { status: 503, body: {} },
    },
    PATH,
  );
  expect(await choice(/^Everyone/)).toBeChecked();

  fireEvent.click(screen.getByRole("radio", { name: /^Owners only/ }));

  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.getByRole("radio", { name: /^Everyone/ })).toBeChecked();
  expect(screen.getByRole("radio", { name: /^Owners only/ })).not.toBeChecked();
});

// fails if: Governance that fails to load does not say so, or Try again does not read it again
it("Governance that fails to load says so, and Try again reads it again", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: [{ status: 503, body: {} }, governance("everyone")],
    },
    PATH,
  );

  expect(await screen.findByRole("heading", { name: "Couldn’t load governance" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  expect(await choice(/^Everyone/)).toBeChecked();
});

// fails if: a session that ended while reading Governance leaves the page instead of signing out
it("an ended session while reading Governance signs out", async () => {
  renderApp(
    {
      "/api/me": [SIGNED_IN, UNAUTHENTICATED],
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: UNAUTHENTICATED,
    },
    PATH,
  );

  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
});
