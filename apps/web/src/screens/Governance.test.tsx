import { GovernanceBody } from "@agora/contracts";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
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
const radio = (name: RegExp) => screen.getByRole("radio", { name });
const refused = (status: number, code: string, title: string) => ({
  status,
  body: { type: "about:blank", title, status, code },
});

// fails if: Governance is not in Manage's sidebar, does not show which "Who can create agents" the workspace has, or
// leaves an option without what it means, disabled or under an error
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
  expect(radio(/^Everyone/)).not.toBeChecked();
  expect(window.location.pathname).toBe(PATH);
  expect(screen.getByText("Rules for everyone in Acme.")).toBeVisible();
  expect(radio(/^Everyone/)).toHaveAccessibleDescription("Every person in the workspace can create agents.");
  expect(radio(/^Owners only/)).toHaveAccessibleDescription(
    "Owners, and the members you allow with Allow creating agents in People.",
  );
  expect(radio(/^Everyone/)).toBeEnabled();
  expect(radio(/^Owners only/)).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: choosing an option does not send it to the API, the options can be chosen again while it is sent, or the
// page does not show what the API answered
it("choosing Owners only sends it and shows it chosen", async () => {
  const answer = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: governance("everyone"),
      [`PUT ${GOVERNANCE}`]: answer.promise,
    },
    PATH,
  );
  expect(await choice(/^Everyone/)).toBeChecked();

  fireEvent.click(radio(/^Owners only/));

  await waitFor(() => expect(radio(/^Everyone/)).toBeDisabled());
  expect(radio(/^Owners only/)).toBeDisabled();
  await act(async () => answer.resolve(governance("owners")));
  await waitFor(() => expect(radio(/^Owners only/)).toBeChecked());
  expect(radio(/^Owners only/)).toBeEnabled();
  expect(radio(/^Everyone/)).toBeEnabled();
  expect(writes(api.requests)).toEqual([`PUT ${GOVERNANCE}`]);
  expect(api.bodies.map((body) => GovernanceBody.parse(body))).toEqual([{ agentCreation: "owners" }]);
});

// fails if: a change that fails says nothing or not why, leaves chosen what the workspace does not have, or keeps the
// error once a later change succeeds
it.each([
  { name: "the API is down", reply: { status: 503, body: {} }, says: "Agora couldn't load this." },
  {
    name: "the API refuses it",
    reply: refused(403, "forbidden", "Only Owners can manage the workspace's governance"),
    says: "Only Owners can manage the workspace's governance",
  },
])("a change that fails because $name says why and keeps the option the workspace has", async ({ reply, says }) => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: governance("everyone"),
      [`PUT ${GOVERNANCE}`]: [reply, governance("owners")],
    },
    PATH,
  );
  expect(await choice(/^Everyone/)).toBeChecked();

  fireEvent.click(radio(/^Owners only/));

  expect(await screen.findByRole("alert")).toHaveTextContent(says);
  expect(radio(/^Everyone/)).toBeChecked();
  expect(radio(/^Owners only/)).not.toBeChecked();
  expect(radio(/^Owners only/)).toBeEnabled();
  fireEvent.click(radio(/^Owners only/));
  await waitFor(() => expect(radio(/^Owners only/)).toBeChecked());
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: a session that ended while changing Governance leaves the page instead of signing out
it("an ended session while changing Governance signs out", async () => {
  renderApp(
    {
      "/api/me": [SIGNED_IN, UNAUTHENTICATED],
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: governance("everyone"),
      [`PUT ${GOVERNANCE}`]: UNAUTHENTICATED,
    },
    PATH,
  );
  expect(await choice(/^Everyone/)).toBeChecked();

  fireEvent.click(radio(/^Owners only/));

  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
});

// fails if: leaving Governance while it is read does not cancel the reading
it("leaving Governance while it is read cancels the reading", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: Promise.withResolvers<never>().promise,
    },
    PATH,
  );
  await waitFor(() => expect(api.requests).toContain(`GET ${GOVERNANCE}`));
  const signal = api.signals[api.requests.indexOf(`GET ${GOVERNANCE}`)];
  expect(signal?.aborted).toBe(false);

  cleanup();

  expect(signal?.aborted).toBe(true);
  await act(async () => undefined);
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
