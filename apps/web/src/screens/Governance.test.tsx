import { GovernanceBody } from "@agora/contracts";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar } from "@/testing/render-app.tsx";
import { writes } from "@/testing/requests.ts";

function renderGovernance(routes: Parameters<typeof renderApp>[0], path: Parameters<typeof renderApp>[1]) {
  return renderApp({ "/api/room-memory/settings": { status: 200, body: { enabled: true } }, ...routes }, path);
}

const GOVERNANCE = "/api/governance";
const GROUPS = "/api/groups";
const PATH = "/manage/governance";
type Rule = "everyone" | "owners" | "groups";

const BUILDERS = { id: "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Builders" };
const ANALYSTS = { id: "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2", name: "Analysts" };
const group = (g: typeof BUILDERS) => ({ ...g, createdAt: "2026-11-07T10:00:00.000Z", members: [] });
const NO_GROUPS = { status: 200, body: { groups: [] } };
const SOME_GROUPS = { status: 200, body: { groups: [group(ANALYSTS), group(BUILDERS)] } };

const option = (rule: Rule, groups: Array<typeof BUILDERS> = []) => ({ rule, groups });
const governance = (agentCreation = option("everyone"), skillCreation = option("everyone")) => ({
  status: 200,
  body: { agentCreation, skillCreation },
});

const UNAUTHENTICATED = {
  status: 401,
  body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
};

const agentsGroup = () => screen.getByRole("radiogroup", { name: "Who can create agents" });
const skillsGroup = () => screen.getByRole("radiogroup", { name: "Who can create Skills" });
const loaded = () => screen.findByRole("radiogroup", { name: "Who can create agents" });
const radio = (name: RegExp, group = agentsGroup()) => within(group).getByRole("radio", { name });
const checkbox = (name: string) => screen.getByRole("checkbox", { name });
const refused = (status: number, code: string, title: string) => ({
  status,
  body: { type: "about:blank", title, status, code },
});
const sent = (bodies: unknown[]) => bodies.map((body) => GovernanceBody.parse(body));

// fails if: Governance is not in Manage's sidebar, does not show both options with what the workspace has, or leaves
// an option without what it means, disabled or under an error
it("an Owner opens Governance from Manage and sees who can create agents and Skills", async () => {
  renderGovernance(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/rooms/all": { status: 200, body: { rooms: [] } },
      [GOVERNANCE]: governance(option("owners"), option("groups", [BUILDERS])),
      [GROUPS]: SOME_GROUPS,
    },
    "/manage/rooms",
  );
  await screen.findByRole("heading", { level: 1, name: "All rooms" });

  fireEvent.click(within(sidebar()).getByRole("link", { name: "Governance" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Governance" })).toBeVisible();
  await loaded();
  expect(radio(/^Owners only/)).toBeChecked();
  expect(radio(/^Everyone/)).not.toBeChecked();
  expect(radio(/^Groups/)).not.toBeChecked();
  expect(radio(/^Groups/, skillsGroup())).toBeChecked();
  expect(window.location.pathname).toBe(PATH);
  expect(screen.getByText("Rules for everyone in Acme.")).toBeVisible();
  expect(radio(/^Everyone/)).toHaveAccessibleDescription("Every person in the workspace can create agents.");
  expect(radio(/^Owners only/)).toHaveAccessibleDescription(
    "Owners, and the members you allow with Allow creating agents in People.",
  );
  expect(radio(/^Groups/)).toHaveAccessibleDescription(
    "Owners, the members you allow in People, and the people of the groups you choose.",
  );
  expect(radio(/^Everyone/, skillsGroup())).toHaveAccessibleDescription(
    "Every person in the workspace can create Skills.",
  );
  expect(radio(/^Owners only/, skillsGroup())).toHaveAccessibleDescription("Only Owners can create Skills.");
  expect(radio(/^Groups/, skillsGroup())).toHaveAccessibleDescription(
    "Owners, and the people of the groups you choose.",
  );
  expect(checkbox("Builders")).toBeChecked();
  expect(checkbox("Analysts")).not.toBeChecked();
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  expect(radio(/^Everyone/)).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: choosing an option does not send only it, the options can be chosen again while it is
// sent, or the page does not show what the API answered
it("choosing Owners only sends it and shows it chosen", async () => {
  const answer = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderGovernance(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: governance(option("everyone"), option("groups", [BUILDERS])),
      [GROUPS]: SOME_GROUPS,
      [`PUT ${GOVERNANCE}`]: answer.promise,
    },
    PATH,
  );
  await loaded();
  expect(radio(/^Everyone/)).toBeChecked();

  fireEvent.click(radio(/^Owners only/));

  await waitFor(() => expect(radio(/^Everyone/)).toBeDisabled());
  expect(radio(/^Owners only/)).toBeDisabled();
  expect(radio(/^Groups/, skillsGroup())).toBeDisabled();
  expect(checkbox("Analysts")).toBeDisabled();
  await act(async () => answer.resolve(governance(option("owners"), option("groups", [BUILDERS]))));
  await waitFor(() => expect(radio(/^Owners only/)).toBeChecked());
  expect(radio(/^Owners only/)).toBeEnabled();
  expect(writes(api.requests)).toEqual([`PUT ${GOVERNANCE}`]);
  expect(sent(api.bodies)).toEqual([{ agentCreation: { rule: "owners", groupIds: [] } }]);
});

// fails if: Groups is saved without a group, the first group checked is not sent, or the last one can be unchecked
it("choosing Groups opens the groups, and the first one checked saves it", async () => {
  const { api } = renderGovernance(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: governance(),
      [GROUPS]: SOME_GROUPS,
      [`PUT ${GOVERNANCE}`]: [
        governance(option("everyone"), option("groups", [BUILDERS])),
        governance(option("everyone"), option("groups", [ANALYSTS, BUILDERS])),
        governance(option("everyone"), option("groups", [ANALYSTS])),
      ],
    },
    PATH,
  );
  await loaded();
  expect(screen.queryByRole("checkbox")).toBeNull();

  fireEvent.click(radio(/^Groups/, skillsGroup()));

  expect(radio(/^Groups/, skillsGroup())).toBeChecked();
  expect(checkbox("Builders")).not.toBeChecked();
  expect(api.bodies).toEqual([]);
  fireEvent.click(checkbox("Builders"));
  await waitFor(() => expect(checkbox("Builders")).toBeChecked());
  expect(checkbox("Builders")).toBeDisabled();
  fireEvent.click(checkbox("Analysts"));
  await waitFor(() => expect(checkbox("Analysts")).toBeChecked());
  expect(checkbox("Builders")).toBeEnabled();
  fireEvent.click(checkbox("Builders"));
  await waitFor(() => expect(checkbox("Builders")).not.toBeChecked());

  expect(sent(api.bodies)).toEqual([
    { skillCreation: { rule: "groups", groupIds: [BUILDERS.id] } },
    { skillCreation: { rule: "groups", groupIds: [BUILDERS.id, ANALYSTS.id] } },
    { skillCreation: { rule: "groups", groupIds: [ANALYSTS.id] } },
  ]);
});

// fails if: leaving Groups before checking one sends anything, or the groups stay open under another rule
it("choosing Groups and then another rule sends only that rule", async () => {
  const { api } = renderGovernance(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: governance(),
      [GROUPS]: SOME_GROUPS,
      [`PUT ${GOVERNANCE}`]: governance(option("owners")),
    },
    PATH,
  );
  await loaded();
  fireEvent.click(radio(/^Groups/));
  expect(checkbox("Builders")).not.toBeChecked();

  fireEvent.click(radio(/^Owners only/));

  await waitFor(() => expect(radio(/^Owners only/)).toBeChecked());
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(sent(api.bodies)).toEqual([{ agentCreation: { rule: "owners", groupIds: [] } }]);
});

// fails if: choosing Groups again while it is the rule sends anything or closes the groups
it("choosing Groups again while it is the rule changes nothing", async () => {
  const { api } = renderGovernance(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: governance(option("groups", [BUILDERS])),
      [GROUPS]: SOME_GROUPS,
    },
    PATH,
  );
  await loaded();

  fireEvent.click(radio(/^Groups/));

  expect(radio(/^Groups/)).toBeChecked();
  expect(checkbox("Builders")).toBeChecked();
  expect(api.bodies).toEqual([]);
});

// fails if: a group checked whose save fails leaves Groups shown as the rule the workspace does not have
it("a group whose save fails leaves the rule the workspace has", async () => {
  renderGovernance(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: governance(),
      [GROUPS]: SOME_GROUPS,
      [`PUT ${GOVERNANCE}`]: { status: 503, body: {} },
    },
    PATH,
  );
  await loaded();
  fireEvent.click(radio(/^Groups/));

  fireEvent.click(checkbox("Builders"));

  expect(await screen.findByRole("alert")).toHaveTextContent("Agora couldn't load this.");
  expect(radio(/^Everyone/)).toBeChecked();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

// fails if: a workspace without groups shows an empty list instead of saying where to make one
it("without groups, Groups says where to create one", async () => {
  renderGovernance(
    { "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [GOVERNANCE]: governance(), [GROUPS]: NO_GROUPS },
    PATH,
  );
  await loaded();

  fireEvent.click(radio(/^Groups/));

  expect(screen.getByText("No groups yet. Create one in Manage → People.")).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull();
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
  renderGovernance(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: governance(),
      [GROUPS]: NO_GROUPS,
      [`PUT ${GOVERNANCE}`]: [reply, governance(option("owners"))],
    },
    PATH,
  );
  await loaded();
  expect(radio(/^Everyone/)).toBeChecked();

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
  renderGovernance(
    {
      "/api/me": [SIGNED_IN, UNAUTHENTICATED],
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: governance(),
      [GROUPS]: NO_GROUPS,
      [`PUT ${GOVERNANCE}`]: UNAUTHENTICATED,
    },
    PATH,
  );
  await loaded();

  fireEvent.click(radio(/^Owners only/));

  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
});

// fails if: leaving Governance while it is read does not cancel the reading
it("leaving Governance while it is read cancels the reading", async () => {
  const { api } = renderGovernance(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: Promise.withResolvers<never>().promise,
      [GROUPS]: Promise.withResolvers<never>().promise,
    },
    PATH,
  );
  await waitFor(() => expect(api.requests).toContain(`GET ${GROUPS}`));
  const signals = [`GET ${GOVERNANCE}`, `GET ${GROUPS}`].map((request) => api.signals[api.requests.indexOf(request)]);
  expect(signals.map((signal) => signal?.aborted)).toEqual([false, false]);

  cleanup();

  expect(signals.map((signal) => signal?.aborted)).toEqual([true, true]);
  await act(async () => undefined);
});

// fails if: Governance, or its groups, failing to load does not say so, or Try again does not read it again
it.each([
  {
    name: "Governance",
    governanceReplies: [{ status: 503, body: {} }, governance()],
    groupReplies: [NO_GROUPS, NO_GROUPS],
  },
  {
    name: "the groups",
    governanceReplies: [governance(), governance()],
    groupReplies: [{ status: 503, body: {} }, NO_GROUPS],
  },
])("$name failing to load says so, and Try again reads it again", async ({ governanceReplies, groupReplies }) => {
  renderGovernance(
    { "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [GOVERNANCE]: governanceReplies, [GROUPS]: groupReplies },
    PATH,
  );

  expect(await screen.findByRole("heading", { name: "Couldn’t load governance" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  await loaded();
  expect(radio(/^Everyone/)).toBeChecked();
});

// fails if: a session that ended while reading Governance leaves the page instead of signing out
it("an ended session while reading Governance signs out", async () => {
  renderGovernance(
    {
      "/api/me": [SIGNED_IN, UNAUTHENTICATED],
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: UNAUTHENTICATED,
      [GROUPS]: UNAUTHENTICATED,
    },
    PATH,
  );

  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
});

// fails if: the workspace Room memory switch remains in a Room instead of Owner-only Manage
it("an Owner turns workspace Room memory off in Manage without changing creation rules", async () => {
  const { api } = renderGovernance(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [GOVERNANCE]: governance(),
      [GROUPS]: NO_GROUPS,
      "PUT /api/room-memory/settings": { status: 200, body: { enabled: false } },
    },
    PATH,
  );
  await loaded();
  expect(screen.queryByRole("switch", { name: "Enable Room memory" })).toBeTruthy();
  fireEvent.click(screen.getByRole("switch", { name: "Enable Room memory" }));
  await waitFor(() => expect(screen.getByRole("switch", { name: "Enable Room memory" })).not.toBeChecked());
  expect(writes(api.requests)).toEqual(["PUT /api/room-memory/settings"]);
  expect(api.bodies).toEqual([{ enabled: false }]);
});
