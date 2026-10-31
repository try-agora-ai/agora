import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, USER, WORKSPACE } from "../testing/render-app.tsx";

// #624 (ADR-0078): My accounts, where a person connects and disconnects their own account on the personal Tools, and
// the Owner's choice of a personal Tool, against the API faked at the network edge.

const AS_MEMBER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };
const TOOL_ID = "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c1";
const AUTHORIZE = "https://github.test/authorize?state=s";
const GITHUB = {
  toolId: TOOL_ID,
  name: "GitHub",
  serverUrl: "https://api.githubcopilot.com/mcp/",
  audience: null,
  connectedAt: null,
  needsReconnecting: false,
};
const BASE = { "/api/me": AS_MEMBER, "/api/rooms": NO_ROOMS };

// fails if: a member cannot reach My accounts from their menu, or Connect does not leave for the sign-in of that Tool
it("a member opens My accounts from their menu and Connect leaves for the Tool's sign-in", async () => {
  const { api, visited } = renderApp({
    ...BASE,
    "/api/me/tools": { status: 200, body: { tools: [GITHUB] } },
    [`POST /api/me/tools/${TOOL_ID}/connect`]: { status: 200, body: { authorizationUrl: AUTHORIZE } },
  });
  await screen.findByRole("list", { name: "Rooms" });
  fireEvent.keyDown(screen.getByRole("button", { name: "Ada Lovelace" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "My accounts" }));

  const row = await screen.findByRole("listitem", { name: "GitHub" });
  expect(within(row).getByText("Not connected")).toBeVisible();
  fireEvent.click(within(row).getByRole("button", { name: "Connect" }));

  await waitFor(() => expect(visited).toEqual([AUTHORIZE]));
  expect(api.requests.filter((request) => request.endsWith("/connect"))).toHaveLength(1);
});

// fails if: the return of the person's sign-in does not say their account is connected, or stays in the address
it("the return lands on My accounts, says the account is connected, and leaves the address clean", async () => {
  renderApp(
    {
      ...BASE,
      "/api/me/tools": { status: 200, body: { tools: [{ ...GITHUB, connectedAt: "2026-10-31T09:00:00.000Z" }] } },
    },
    `/accounts?connected=${TOOL_ID}`,
  );

  expect(await screen.findByText("Your account on GitHub is connected.")).toBeVisible();
  expect(window.location.pathname).toBe("/accounts");
  expect(window.location.search).toBe("");
});

const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a8d1";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a8e1";
const resumedReturn = `/accounts?connected=${TOOL_ID}&resumedRoom=${ROOM_ID}&resumedAgent=${ATLAS}`;
const roomWith = (agents: Array<{ agentId: string; name: string }>) => ({
  status: 200,
  body: {
    id: ROOM_ID,
    name: "launch-plan",
    createdAt: "2026-10-31T09:00:00.000Z",
    members: [],
    agents: agents.map((agent) => ({ ...agent, archived: false })),
  },
});
const CONNECTED = { status: 200, body: { tools: [{ ...GITHUB, connectedAt: "2026-10-31T09:00:00.000Z" }] } };

// fails if: a return that let a run go on does not say which agent goes on where, or does not lead back to its Room
// (#626 review, N1)
it("a return that let a run go on says its agent goes on in its Room, with the way back", async () => {
  renderApp(
    {
      ...BASE,
      "/api/me/tools": CONNECTED,
      [`/api/rooms/${ROOM_ID}`]: roomWith([
        { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a8e2", name: "Nova" },
        { agentId: ATLAS, name: "Atlas" },
      ]),
    },
    resumedReturn,
  );

  const note = await screen.findByText("Atlas goes on in launch-plan.");
  expect(within(note.closest("p") ?? document.body).getByRole("link", { name: "Back to launch-plan" })).toHaveAttribute(
    "href",
    `/rooms/${ROOM_ID}`,
  );
});

// fails if: a return whose Room could not be read, or no longer has the agent, names them anyway or leads nowhere
it.each([
  ["the Room cannot be read", { status: 404, body: null }],
  ["the agent is not in the Room", roomWith([{ agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a8e2", name: "Nova" }])],
])("a return whose run goes on says it plainly when %s", async (_, room) => {
  renderApp({ ...BASE, "/api/me/tools": CONNECTED, [`/api/rooms/${ROOM_ID}`]: room }, resumedReturn);

  const note = await screen.findByText("The run goes on in its Room.");
  expect(within(note.closest("p") ?? document.body).getByRole("link", { name: "Back to the Room" })).toHaveAttribute(
    "href",
    `/rooms/${ROOM_ID}`,
  );
});

// fails if: the note shows before its Room is read
it("a return whose run goes on says nothing of it until its Room is read", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp(
    { ...BASE, "/api/me/tools": CONNECTED, [`/api/rooms/${ROOM_ID}`]: held.promise },
    resumedReturn,
  );

  expect(await screen.findByText("Your account on GitHub is connected.")).toBeVisible();
  await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM_ID}`));
  expect(screen.queryByText(/goes on/)).toBeNull();
  held.resolve(roomWith([{ agentId: ATLAS, name: "Atlas" }]));
  expect(await screen.findByText("Atlas goes on in launch-plan.")).toBeVisible();
});

// fails if: a return without a run that goes on reads a Room, or one that names half of it is taken whole
it.each([
  [`/accounts?connected=${TOOL_ID}`],
  [`/accounts?connected=${TOOL_ID}&resumedRoom=${ROOM_ID}`],
  [`/accounts?connected=${TOOL_ID}&resumedAgent=${ATLAS}`],
])("a return %s reads no Room", async (address) => {
  const { api } = renderApp({ ...BASE, "/api/me/tools": CONNECTED }, address);

  expect(await screen.findByText("Your account on GitHub is connected.")).toBeVisible();
  expect(api.requests.filter((request) => request.startsWith("GET /api/rooms/"))).toEqual([]);
});

// fails if: Disconnect does not ask the API to retire the person's account, or the row still says Connected
it("Disconnect retires the person's account and the row says Not connected", async () => {
  const { api } = renderApp(
    {
      ...BASE,
      "/api/me/tools": { status: 200, body: { tools: [{ ...GITHUB, connectedAt: "2026-10-31T09:00:00.000Z" }] } },
      [`DELETE /api/me/tools/${TOOL_ID}/account`]: { status: 204, body: null },
    },
    "/accounts",
  );
  const row = await screen.findByRole("listitem", { name: "GitHub" });

  fireEvent.click(within(row).getByRole("button", { name: "Disconnect" }));

  expect(await within(row).findByText("Not connected")).toBeVisible();
  expect(api.requests).toContain(`DELETE /api/me/tools/${TOOL_ID}/account`);
});

// fails if: the Owner's choice of each person's own account does not reach the API, or the list hides that a Tool is
// personal and how many connected
it("the Owner installs a Tool with each person's own account, and the list says Personal with how many", async () => {
  const personal = {
    id: TOOL_ID,
    name: "GitHub",
    serverUrl: "https://api.githubcopilot.com/mcp/",
    audience: null,
    account: { name: "GitHub" },
    connectedBy: { id: USER.id, name: USER.name },
    connectedAt: "2026-10-31T09:00:00.000Z",
    needsReconnecting: false,
    needsReconnectingSince: null,
    authMethod: "oauth",
    accountMode: "personal",
    connectedAccounts: 2,
    operations: [],
  };
  const catalog = {
    items: [
      {
        id: "github",
        name: "GitHub",
        description: "Repositories.",
        serverUrl: "https://api.githubcopilot.com/mcp/",
        available: true,
        tool: null,
      },
    ],
  };
  const { api, visited } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/tools": { status: 200, body: { tools: [personal] } },
      "/api/library/tools/catalog": { status: 200, body: catalog },
      "POST /api/library/tools/oauth/start": { status: 200, body: { authorizationUrl: AUTHORIZE } },
    },
    "/library/tools",
  );
  const row = await screen.findByRole("listitem", { name: "GitHub" });
  expect(within(row).getByText("Personal · 2")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Add tool" }));
  const dialog = screen.getByRole("dialog", { name: "Add tools" });
  fireEvent.click(within(await within(dialog).findByRole("listitem", { name: "GitHub" })).getByRole("button"));
  // Each step is a dialog of its own: the connection's is read again.
  const connecting = await screen.findByRole("dialog", { name: "Configure GitHub" });
  fireEvent.click(within(connecting).getByRole("radio", { name: /^Personal accounts/ }));
  fireEvent.click(within(connecting).getByRole("button", { name: "Set up connection" }));

  await waitFor(() => expect(visited).toEqual([AUTHORIZE]));
  expect(api.bodies.at(-1)).toEqual({
    name: "GitHub",
    serverUrl: "https://api.githubcopilot.com/mcp/",
    audience: null,
    accountMode: "personal",
  });
});

// fails if: the Owner reconnects a personal Tool without being told it disconnects everyone's own account, or the
// confirmation does not go on to the sign-in (#624 review, N2)
it("reconnecting a personal Tool asks the Owner first, saying everyone connects again", async () => {
  const personal = {
    id: TOOL_ID,
    name: "GitHub",
    serverUrl: "https://api.githubcopilot.com/mcp/",
    audience: null,
    account: { name: "GitHub" },
    connectedBy: { id: USER.id, name: USER.name },
    connectedAt: "2026-10-31T09:00:00.000Z",
    needsReconnecting: true,
    needsReconnectingSince: null,
    authMethod: "oauth",
    accountMode: "personal",
    connectedAccounts: 2,
    operations: [],
  };
  const { api, visited } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/tools": { status: 200, body: { tools: [personal] } },
      [`/api/library/tools/${TOOL_ID}`]: { status: 200, body: personal },
      [`POST /api/library/tools/${TOOL_ID}/reconnect`]: { status: 200, body: { authorizationUrl: AUTHORIZE } },
    },
    "/library/tools",
  );
  const row = await screen.findByRole("listitem", { name: "GitHub" });

  fireEvent.click(within(row).getByRole("button", { name: "Reconnect" }));
  fireEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Reconnect GitHub?" });

  expect(api.requests.some((request) => request.endsWith("/reconnect"))).toBe(false);
  expect(within(confirm).getByText(/Everyone's own account on GitHub is disconnected/)).toBeVisible();
  fireEvent.click(within(confirm).getByRole("button", { name: "Reconnect" }));
  await waitFor(() => expect(visited).toEqual([AUTHORIZE]));
});

// fails if: a person whose own account a run's server refused does not see it, or cannot connect it again (#625)
it("an account a run's server refused says Needs reconnecting and offers Reconnect", async () => {
  const refused = { ...GITHUB, connectedAt: "2026-10-31T09:00:00.000Z", needsReconnecting: true };
  const { visited } = renderApp(
    {
      ...BASE,
      "/api/me/tools": { status: 200, body: { tools: [refused] } },
      [`POST /api/me/tools/${TOOL_ID}/connect`]: { status: 200, body: { authorizationUrl: AUTHORIZE } },
    },
    "/accounts",
  );
  const row = await screen.findByRole("listitem", { name: "GitHub" });

  expect(within(row).getByText("Needs reconnecting")).toBeVisible();
  expect(within(row).getByRole("button", { name: "Disconnect" })).toBeVisible();
  fireEvent.click(within(row).getByRole("button", { name: "Reconnect" }));

  await waitFor(() => expect(visited).toEqual([AUTHORIZE]));
});
