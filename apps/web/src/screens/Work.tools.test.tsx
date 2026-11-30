import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ToolPage } from "@/components/agora/tool-page.tsx";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar, USER, WORKSPACE } from "../testing/render-app.tsx";

// #390: Library → Tools as design/379-tools draws it, against the API faked at the network edge.

const AS_MEMBER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };
const ANA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a5d1", name: "Ana Lima" };
const PRODUCT_DOCS = { collectionId: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a7c1", name: "Product docs" };

const operation = (
  name: string,
  access: "read" | "write",
  readOnlyHint: boolean,
  description: string | null = null,
) => ({
  name,
  description,
  inputSchema: { type: "object" },
  access,
  readOnlyHint,
  problem: null,
});

const LINEAR = {
  id: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c1",
  name: "Linear",
  serverUrl: "https://mcp.linear.app/mcp",
  authMethod: "api_key",
  accountMode: "shared",
  connectedAccounts: 0,
  audience: PRODUCT_DOCS,
  account: { name: "agora-bot@acme.com" },
  connectedBy: ANA,
  connectedAt: "2026-10-25T13:14:00.000Z",
  needsReconnecting: false,
  needsReconnectingSince: null,
  operations: [
    operation("create_issue", "write", false, "Create a new issue in a team."),
    operation("get_issue", "read", true, "Get an issue with its description, state and comments."),
    operation("list_issues", "read", true, "List issues in the workspace, filtered by team, state or assignee."),
  ],
};
const DOCS_SEARCH = {
  id: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c2",
  name: "Docs search",
  serverUrl: "https://mcp.docs.acme.com/mcp",
  authMethod: "api_key",
  accountMode: "shared",
  connectedAccounts: 0,
  audience: null,
  account: { name: "docs-bot@acme.com" },
  connectedBy: ANA,
  connectedAt: "2026-10-22T10:00:00.000Z",
  needsReconnecting: false,
  needsReconnectingSince: null,
  operations: [operation("search", "read", true)],
};
// #405: the day the server refused Linear's token, a day before the screens are seen.
const REFUSED_LINEAR = { ...LINEAR, needsReconnecting: true, needsReconnectingSince: "2026-10-24T10:30:00.000Z" };
const seenOn = () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-10-25T12:00:00.000Z"));
};

afterEach(() => {
  vi.useRealTimers();
});
const NO_TOOLS = { status: 200, body: { tools: [] } };

// fails if: a Tool's connection date is formatted against its own year instead of the current year
it.each([2025, 2027])("the Tools list includes the year of a Tool connected in %i", async (year) => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/tools": {
        status: 200,
        body: { tools: [{ ...LINEAR, connectedAt: new Date(year, 9, 25, 10).toISOString() }] },
      },
    },
    "/library/tools",
  );

  const linear = await screen.findByRole("listitem", { name: "Linear" });
  expect(within(linear).getByText(`Connected by Ana Lima on Oct 25, ${year} · agora-bot@acme.com`)).toBeVisible();
});

// fails if: the list leaves out the audience, who connected it with which account, how many operations only read, or
// the state
it("an Owner sees each Tool with its audience, who connected it, its operations and state", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/tools": { status: 200, body: { tools: [LINEAR, DOCS_SEARCH] } },
    },
    "/library/tools",
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Tools" })).toBeVisible();
  const linear = await screen.findByRole("listitem", { name: "Linear" });
  expect(within(linear).getByText("Connected by Ana Lima on Oct 25 · agora-bot@acme.com")).toBeVisible();
  expect(within(linear).getByText("Product docs")).toBeVisible();
  expect(within(linear).getByText("Active")).toBeVisible();
  expect(within(linear).getByText("3 operations · 2 Read")).toBeVisible();
  // #427: the row opens the Tool, as a row of the Library does; there is no Manage beside it.
  expect(within(linear).getByRole("button", { name: "Linear" })).toBeVisible();
  expect(within(linear).queryByRole("button", { name: "Manage" })).toBeNull();
  const docs = screen.getByRole("listitem", { name: "Docs search" });
  expect(within(docs).getByText("Workspace")).toBeVisible();
  expect(within(docs).getByText("1 operation · 1 Read")).toBeVisible();
});

// fails if: a filter of the list shows a Tool in another state, the search does not narrow it, or the count is not the
// shown Tools' (#427, the Library's list)
it("the filters show only the Tools in the chosen state, and the search narrows them", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/tools": { status: 200, body: { tools: [LINEAR, { ...DOCS_SEARCH, needsReconnecting: true }] } },
    },
    "/library/tools",
  );
  const shown = () =>
    within(screen.getByRole("list", { name: "Tools" }))
      .queryAllByRole("listitem")
      .map((row) => row.getAttribute("aria-label"));
  await screen.findByRole("listitem", { name: "Linear" });
  const states = screen.getByRole("group", { name: "Tool states" });
  const choose = (name: string) => {
    fireEvent.click(within(states).getByRole("button", { name }));
  };

  choose("Needs reconnecting");
  expect(shown()).toEqual(["Docs search"]);
  expect(screen.getByText("1 Tool")).toBeVisible();
  choose("Active");
  expect(shown()).toEqual(["Linear"]);
  choose("All");
  expect(shown()).toEqual(["Linear", "Docs search"]);
  fireEvent.change(screen.getByRole("searchbox", { name: "Search Tools" }), { target: { value: "search" } });
  expect(shown()).toEqual(["Docs search"]);
});

// fails if: coming back to Tools waits for its list again, shows a skeleton while it is read again, or does not
// read it again behind the list it shows (#476)
it("coming back to Tools shows its list at once, and what is read again replaces it without a skeleton", async () => {
  const again = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/tools": [{ status: 200, body: { tools: [LINEAR] } }, again.promise],
      "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
    },
    "/library/tools",
  );
  await screen.findByRole("listitem", { name: "Linear" });
  fireEvent.click(within(sidebar()).getByRole("link", { name: "Agents" }));
  await screen.findByRole("heading", { level: 1, name: "Agents" });

  fireEvent.click(within(sidebar()).getByRole("link", { name: "Tools" }));

  expect(screen.getByRole("listitem", { name: "Linear" })).toBeVisible();
  expect(screen.queryByRole("status", { name: "Loading Tools" })).toBeNull();
  await act(async () => again.resolve({ status: 200, body: { tools: [LINEAR, DOCS_SEARCH] } }));
  expect(await screen.findByRole("listitem", { name: "Docs search" })).toBeVisible();
  expect(api.requests.filter((request) => request === "GET /api/library/tools")).toHaveLength(2);
});

// fails if: the list of Tools kept for a workspace shows in another, or after the person signed out (#476)
it.each(["another workspace", "signing out"])("after %s, the Tools kept are not shown", async (after) => {
  const seen = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/tools": { status: 200, body: { tools: [LINEAR] } },
      "POST /api/auth/sign-out": { status: 200, body: {} },
    },
    "/library/tools",
  );
  await screen.findByRole("listitem", { name: "Linear" });
  if (after === "signing out") {
    fireEvent.keyDown(screen.getByRole("button", { name: "Ada Lovelace" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    await screen.findByRole("button", { name: "Sign in with Google" });
  }
  seen.container.remove();
  cleanup();

  const workspace =
    after === "signing out" ? WORKSPACE : { ...WORKSPACE, id: "workspace_0199e5c2-7f3a-7b4c-8d5e-0000000000b2" };
  renderApp(
    {
      "/api/me": { status: 200, body: { user: USER, workspace: { ...workspace, role: "owner" } } },
      "/api/rooms": NO_ROOMS,
      "/api/library/tools": new Promise(() => undefined),
    },
    "/library/tools",
  );

  expect(await screen.findByRole("status", { name: "Loading Tools" })).toBeInTheDocument();
  expect(screen.queryByRole("listitem", { name: "Linear" })).toBeNull();
});

// fails if: the empty list does not say so as the approved capture (#423), or offers Add tool twice
it("an empty list says No Tools yet and offers Add tool", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "/api/library/tools": NO_TOOLS }, "/library/tools");

  expect(await screen.findByRole("heading", { name: "No Tools yet" })).toBeVisible();
  expect(screen.getByText("Nothing to show here yet.")).toBeVisible();
  expect(screen.getAllByRole("button", { name: "Add tool" })).toHaveLength(1);
});

// fails if: a Tool the server refused the token of reads Active, or offers Manage instead of Replace token
it("a Tool whose token was refused reads Needs reconnecting and offers Replace token", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/tools": { status: 200, body: { tools: [{ ...LINEAR, needsReconnecting: true }] } },
    },
    "/library/tools",
  );

  const linear = await screen.findByRole("listitem", { name: "Linear" });
  expect(within(linear).getByText("Needs reconnecting")).toBeVisible();
  expect(within(linear).getByText("Agents can't use it")).toBeVisible();
  expect(within(linear).getByRole("button", { name: "Replace token" })).toBeVisible();
  expect(within(linear).queryByRole("button", { name: "Manage" })).toBeNull();
});

// fails if: the list does not say since when agents can't use a Tool whose token was refused (#405)
it("a Tool whose token was refused says since when agents can't use it", async () => {
  seenOn();
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/tools": { status: 200, body: { tools: [REFUSED_LINEAR] } },
    },
    "/library/tools",
  );

  const linear = await screen.findByRole("listitem", { name: "Linear" });
  expect(within(linear).getByText("Since Oct 24 · agents can't use it")).toBeVisible();
});

// fails if: Library hides Tools from an Owner, or the sidebar does not lead there
it("an Owner finds Tools in Library", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/tools": NO_TOOLS,
      "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
      "/api/agents/models": { status: 200, body: { models: [] } },
    },
    "/",
  );

  const navigation = within(await screen.findByRole("navigation", { name: "Sidebar" }));
  await openSidebarArea("Library");
  const library = navigation.getByRole("list", { name: "Library" });
  expect(
    within(library)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Agents", "Skills", "Routines", "Tools", "Collections", "Connections"]);
  const knowledge = within(sidebar()).getByRole("list", { name: "Knowledge" });
  expect(
    within(knowledge)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Collections", "Connections"]);
  fireEvent.click(within(library).getByRole("link", { name: "Tools" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Tools" })).toBeVisible();
  expect(window.location.pathname).toBe("/library/tools");
});

// fails if: a member sees Tools in the sidebar, reaches a Tool's page, or the web asks the API for the Tools
it.each(["/library/tools", `/library/tools/${LINEAR.id}`])(
  "a member at %s reads Page not found, without Tools in the sidebar",
  async (path) => {
    const { api } = renderApp({ "/api/me": AS_MEMBER, "/api/rooms": NO_ROOMS }, path);

    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Go to Agents" })).toBeVisible();
    expect(within(sidebar()).queryByRole("link", { name: "Tools" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add tool" })).toBeNull();
    expect(api.requests.filter((request) => request.includes("/tools"))).toEqual([]);
  },
);

// The canary (ADR-0014): what the Owner pastes must never come back on screen.
const TOKEN = "lin_api_zzcanary-token-7f3a";
const COLLECTIONS = {
  status: 200,
  body: {
    collections: [
      {
        id: PRODUCT_DOCS.collectionId,
        name: "Product docs",
        items: [],
        createdAt: "2026-10-20T10:00:00.000Z",
        canManage: true,
        peopleWithAccess: 0,
        roomCount: 1,
      },
    ],
    canCreate: true,
  },
};
const CONNECTED = {
  ...LINEAR,
  audience: null,
  operations: LINEAR.operations.map((each) => ({ ...each, access: "write" })),
};

// #708: the server chosen is configured in a dialog of its own, over the catalog ("Add tools").
const addDialog = () => screen.getByRole("dialog", { name: /^(Configure .+|Add MCP server)$/ });
const type = (label: string, value: string) =>
  fireEvent.change(within(addDialog()).getByLabelText(label), { target: { value } });

/** #623: the catalog "Add tool" opens with, Linear only. */
const CATALOG = {
  status: 200,
  body: {
    items: [
      {
        id: "linear",
        name: "Linear",
        description: "Project management and issue tracking.",
        serverUrl: "https://mcp.linear.app/mcp",
        available: true,
        tool: null,
      },
    ],
  },
};

/**
 * Add tool, by Add MCP server with the shared account given by a token (#717: a server of the catalog only signs in);
 * `server` "Linear" types Linear's name and address, "Add MCP server" leaves them to the test.
 */
async function openAdd(routes: Parameters<typeof renderApp>[0], server = "Linear") {
  const rendered = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/collections": COLLECTIONS,
      "/api/library/tools/catalog": CATALOG,
      ...routes,
    },
    "/library/tools",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add tool" }));
  const catalog = screen.getByRole("dialog", { name: "Add tools" });
  fireEvent.click(within(catalog).getByRole("button", { name: "Add MCP server" }));
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Use a token instead" }));
  if (server === "Linear") {
    type("Name", "Linear");
    type("Address", "https://mcp.linear.app/mcp");
  }
  return rendered;
}

// fails if: Connect does not send Linear's address with the token and the account, step two does not show each
// operation as the API classified it (ADR-0168) or hides the server's hint, Add tool does not save the audience and the
// classes changed, or the token shows again anywhere after it was sent
it("adding Linear: each operation arrives as the API classified it, with the server's hint, and the token never shows again", async () => {
  const { api } = await openAdd({
    "/api/library/tools": [NO_TOOLS, { status: 200, body: { tools: [LINEAR] } }],
    "POST /api/library/tools": { status: 201, body: CONNECTED },
    [`PUT /api/library/tools/${LINEAR.id}/audience`]: { status: 200, body: { ...CONNECTED, audience: PRODUCT_DOCS } },
    [`PUT /api/library/tools/${LINEAR.id}/operations`]: { status: 200, body: LINEAR },
    [`/api/library/tools/${LINEAR.id}/access`]: { status: 200, body: { items: [] } },
  });

  // #717: a token only by Add MCP server.
  expect(addDialog()).toHaveAccessibleName("Add MCP server");
  type("Token", TOKEN);
  type("Account", "agora-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Set up connection" }));

  const setUp = await screen.findByRole("dialog", { name: "Set up Linear" });
  expect(
    within(setUp).getByText(
      "Linear offers 3 operations. Choose where agents can use them, check what each one does, and how far each agent may go.",
    ),
  ).toBeVisible();
  expect(within(setUp).getByText("0 of 3 Read")).toBeVisible();
  for (const name of ["create_issue", "get_issue", "list_issues"]) {
    const row = within(setUp).getByRole("listitem", { name });
    expect(within(row).getByRole("radio", { name: "Write" })).toBeChecked();
    expect(within(row).getByRole("radio", { name: "Read" })).not.toBeChecked();
  }
  expect(
    within(within(setUp).getByRole("listitem", { name: "list_issues" })).getByText("Server: read-only"),
  ).toBeVisible();
  expect(
    within(within(setUp).getByRole("listitem", { name: "create_issue" })).queryByText("Server: read-only"),
  ).toBeNull();
  expect(document.body.innerHTML).not.toContain(TOKEN);

  fireEvent.click(
    within(within(setUp).getByRole("listitem", { name: "list_issues" })).getByRole("radio", { name: "Read" }),
  );
  expect(within(setUp).getByText("1 of 3 Read")).toBeVisible();
  fireEvent.pointerDown(within(setUp).getByRole("button", { name: "Audience: Workspace" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Product docs" }));
  expect(within(setUp).getByText("Agents can use Linear only in the Rooms that have Product docs.")).toBeVisible();
  fireEvent.click(within(setUp).getByRole("button", { name: "Add tool" }));

  expect(await screen.findByRole("listitem", { name: "Linear" })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.bodies).toEqual([
    {
      name: "Linear",
      serverUrl: "https://mcp.linear.app/mcp",
      token: TOKEN,
      accountName: "agora-bot@acme.com",
      audience: null,
    },
    { audience: { collectionId: PRODUCT_DOCS.collectionId } },
    { operations: [{ name: "list_issues", access: "read" }] },
  ]);
  expect(document.body.innerHTML).not.toContain(TOKEN);
});

// fails if: Add tool closes the dialog before the levels chosen on it are saved, or a refused one is lost (ADR-0168)
it("Add tool saves the agent levels chosen on the set up, and a refusal keeps the dialog open with why", async () => {
  const atlas = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e9";
  const access = {
    status: 200,
    body: {
      items: [{ agent: { id: atlas, name: "Atlas" }, tool: { id: LINEAR.id, name: "Linear" }, level: "read_write" }],
    },
  };
  const refused = { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } };
  const { api } = await openAdd({
    "/api/library/tools": [NO_TOOLS, { status: 200, body: { tools: [LINEAR] } }],
    "POST /api/library/tools": { status: 201, body: CONNECTED },
    [`/api/library/tools/${LINEAR.id}/access`]: access,
    [`PUT /api/library/tools/${LINEAR.id}/access/${atlas}`]: [refused, { status: 204, body: null }],
  });
  type("Token", TOKEN);
  type("Account", "agora-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Set up connection" }));
  const setUp = await screen.findByRole("dialog", { name: "Set up Linear" });
  const atlasAccess = await within(setUp).findByRole("radiogroup", { name: "Access of Atlas" });
  fireEvent.click(within(atlasAccess).getByRole("radio", { name: "Ask for approval" }));

  fireEvent.click(within(setUp).getByRole("button", { name: "Add tool" }));
  expect(await within(setUp).findByText("Not found")).toBeVisible();
  expect(screen.getByRole("dialog", { name: "Set up Linear" })).toBe(setUp);
  fireEvent.click(within(setUp).getByRole("button", { name: "Add tool" }));

  expect(await screen.findByRole("listitem", { name: "Linear" })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.bodies.slice(1)).toEqual([{ level: "ask" }, { level: "ask" }]);
});

// fails if: while the token is checked, the dialog does not say so, or says it is opening a sign-in (#708)
it("while Set up connection checks the token, the dialog says Connecting and what it checks", async () => {
  await openAdd({
    "/api/library/tools": NO_TOOLS,
    "POST /api/library/tools": Promise.withResolvers<never>().promise,
  });
  type("Token", TOKEN);
  type("Account", "agora-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Set up connection" }));

  expect(await within(addDialog()).findByRole("button", { name: "Connecting…" })).toBeDisabled();
  expect(within(addDialog()).getByRole("status")).toHaveTextContent(
    "Checking the token and asking Linear for its operations…",
  );
});

// fails if: a token left empty, or only spaces, is sent instead of asked for (#717: on Add MCP server)
it("Set up connection asks for the token and the account before anything is sent", async () => {
  const { api } = await openAdd({ "/api/library/tools": NO_TOOLS });
  type("Token", "   ");

  fireEvent.click(within(addDialog()).getByRole("button", { name: "Set up connection" }));

  expect(within(addDialog()).getByLabelText("Token")).toHaveAccessibleDescription("Paste the token.");
  expect(within(addDialog()).getByLabelText("Account")).toHaveAccessibleDescription("Enter the account.");
  expect(api.bodies).toEqual([]);
});

// fails if: another MCP server is not sent by the name and address typed
it("adding another MCP server sends the name and address typed, with its token", async () => {
  const docs = { ...DOCS_SEARCH, operations: [operation("search", "write", true)] };
  const { api } = await openAdd(
    {
      "/api/library/tools": NO_TOOLS,
      "POST /api/library/tools": { status: 201, body: docs },
    },
    "Add MCP server",
  );

  type("Name", "Docs search");
  type("Address", "https://mcp.docs.acme.com/mcp");
  type("Token", TOKEN);
  type("Account", "docs-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Set up connection" }));

  expect(await screen.findByRole("dialog", { name: "Set up Docs search" })).toBeVisible();
  expect(api.bodies).toEqual([
    {
      name: "Docs search",
      serverUrl: "https://mcp.docs.acme.com/mcp",
      token: TOKEN,
      accountName: "docs-bot@acme.com",
      audience: null,
    },
  ]);
});

const problem = (status: number, code: string) => ({
  status,
  body: { type: "about:blank", title: "No", status, code },
});

// fails if: a refusal of the server is not shown where the design puts it, or a refused token stays in its field
it.each([
  {
    code: "tool_token_refused",
    reply: problem(422, "tool_token_refused"),
    field: "Token",
    text: "Linear refused this token, so nothing was saved. Create a new one signed in as the dedicated account, and paste it here.",
  },
  {
    code: "tool_server_unavailable",
    reply: problem(503, "tool_server_unavailable"),
    field: null,
    text: "mcp.linear.app didn't answer as an MCP server. Check the address, or try again.",
  },
])("Connect refused with $code says so and keeps the dialog open", async ({ reply, field, text }) => {
  await openAdd({ "/api/library/tools": NO_TOOLS, "POST /api/library/tools": reply });

  type("Token", TOKEN);
  type("Account", "agora-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Set up connection" }));

  expect(await within(addDialog()).findByText(text)).toBeVisible();
  expect(within(addDialog()).getByLabelText("Token")).toHaveValue(field === "Token" ? "" : TOKEN);
  expect(within(addDialog()).getByLabelText("Account")).toHaveValue("agora-bot@acme.com");
});

// fails if: an address the API refuses is not marked on the Address field
it("an address the API refuses is marked on Address", async () => {
  await openAdd(
    { "/api/library/tools": NO_TOOLS, "POST /api/library/tools": problem(422, "tool_server_refused") },
    "Add MCP server",
  );

  type("Name", "Docs search");
  type("Address", "http://10.0.4.12:8080/mcp");
  type("Token", TOKEN);
  type("Account", "docs-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Set up connection" }));

  const address = within(addDialog()).getByLabelText("Address");
  await waitFor(() => expect(address).toHaveAttribute("aria-invalid", "true"));
  expect(within(addDialog()).getByText("Agora connects only to https addresses on the public internet.")).toBeVisible();
});

// fails if: leaving the second step keeps a Tool nobody finished setting up
it("Cancel on the second step removes the Tool Connect created", async () => {
  const { api } = await openAdd({
    "/api/library/tools": [NO_TOOLS, NO_TOOLS],
    "POST /api/library/tools": { status: 201, body: CONNECTED },
    [`DELETE /api/library/tools/${LINEAR.id}`]: { status: 204, body: null },
  });
  type("Token", TOKEN);
  type("Account", "agora-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Set up connection" }));

  const setUp = await screen.findByRole("dialog", { name: "Set up Linear" });
  fireEvent.click(within(setUp).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(api.requests).toContain(`DELETE /api/library/tools/${LINEAR.id}`));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

// fails if: a retry after the audience was saved compares the choice with the dialog's start instead of what the API
// kept, so going back to Workspace never reaches the API and the Tool stays limited to the Collection
it("a retry after a failed Add tool sends Workspace when the audience was saved on a Collection", async () => {
  const { api } = await openAdd({
    "/api/library/tools": [NO_TOOLS, { status: 200, body: { tools: [CONNECTED] } }],
    "POST /api/library/tools": { status: 201, body: CONNECTED },
    [`PUT /api/library/tools/${LINEAR.id}/audience`]: [
      { status: 200, body: { ...CONNECTED, audience: PRODUCT_DOCS } },
      { status: 200, body: CONNECTED },
    ],
    [`PUT /api/library/tools/${LINEAR.id}/operations`]: [
      problem(503, "service_unavailable"),
      { status: 200, body: CONNECTED },
    ],
  });
  type("Token", TOKEN);
  type("Account", "agora-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Set up connection" }));

  const setUp = await screen.findByRole("dialog", { name: "Set up Linear" });
  const audience = async (from: string, to: string) => {
    fireEvent.pointerDown(within(setUp).getByRole("button", { name: `Audience: ${from}` }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: to }));
  };
  await audience("Workspace", "Product docs");
  fireEvent.click(
    within(within(setUp).getByRole("listitem", { name: "list_issues" })).getByRole("radio", { name: "Read" }),
  );
  fireEvent.click(within(setUp).getByRole("button", { name: "Add tool" }));
  expect(await within(setUp).findByRole("alert")).toBeVisible();

  await audience("Product docs", "Workspace");
  fireEvent.click(within(setUp).getByRole("button", { name: "Add tool" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.bodies).toEqual([
    {
      name: "Linear",
      serverUrl: "https://mcp.linear.app/mcp",
      token: TOKEN,
      accountName: "agora-bot@acme.com",
      audience: null,
    },
    { audience: { collectionId: PRODUCT_DOCS.collectionId } },
    { operations: [{ name: "list_issues", access: "read" }] },
    { audience: null },
    { operations: [{ name: "list_issues", access: "read" }] },
  ]);
});

const pageOf = (routes: Parameters<typeof renderApp>[0], tool: object = LINEAR) =>
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/collections": COLLECTIONS,
      [`/api/library/tools/${LINEAR.id}`]: { status: 200, body: tool },
      ...routes,
    },
    `/library/tools/${LINEAR.id}`,
  );

// fails if: a Tool connected by sign-in calls its account a token, says the shared one or each person's as the
// other, counts people in the wrong number, or tells to Update list instead of Reconnect
it.each([
  ["shared", 0, "Shared · signed in on Oct 25. Agora renews the access on its own."],
  ["personal", 1, "Personal · 1 person connected their own account. Agora renews each one on its own."],
  ["personal", 2, "Personal · 2 people connected their own account. Agora renews each one on its own."],
])("a Tool signed in with the %s account (%i connected) says so under Account", async (accountMode, count, text) => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
  pageOf({}, { ...LINEAR, authMethod: "oauth", accountMode, connectedAccounts: count });

  expect(await screen.findByText("Account")).toBeVisible();
  expect(screen.queryByText("Token")).toBeNull();
  expect(screen.getByText(text)).toBeVisible();
  expect(
    screen.getByText(
      /Agora reads the list once a day, or at once with Reconnect, and shows what changed in Changes\.$/,
    ),
  ).toBeVisible();
});

// fails if: a Tool connected with a token calls it an account, or tells to Reconnect instead of Update list
it("a Tool connected with a token says so under Token", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
  pageOf({});

  expect(await screen.findByText("Token")).toBeVisible();
  expect(screen.queryByText("Account")).toBeNull();
  expect(screen.getByText("Saved on Oct 25. Agora never shows it again.")).toBeVisible();
  expect(
    screen.getByText(
      /Agora reads the list once a day, or at once with Update list, and shows what changed in Changes\.$/,
    ),
  ).toBeVisible();
});

// fails if: choosing a Collection as the audience does not send it
it("choosing a Collection as a Tool's audience sends it", async () => {
  const { api } = pageOf(
    {
      [`PUT /api/library/tools/${LINEAR.id}/audience`]: { status: 200, body: LINEAR },
    },
    { ...LINEAR, audience: null },
  );

  fireEvent.pointerDown(await screen.findByRole("button", { name: "Audience: Workspace" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Product docs" }));

  expect(await screen.findByRole("button", { name: "Audience: Product docs" })).toBeVisible();
  expect(api.bodies).toEqual([{ audience: { collectionId: PRODUCT_DOCS.collectionId } }]);
});

const ATLAS_ID = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const usersOf = (agents: Array<{ id: string; name: string; archived: boolean }>) => ({
  [`/api/library/tools/${LINEAR.id}/agents`]: { status: 200, body: { agents } },
});
const openUsedBy = async (name: string) => {
  fireEvent.mouseDown(await screen.findByRole("tab", { name }));
  fireEvent.click(screen.getByRole("tab", { name }));
};

// fails if: a Tool's Used by does not name the agents that have it, archived ones marked, counts wrong, or an agent
// does not open its page (#429)
it("a Tool's Used by names the agents that have it, archived ones marked, and opens an agent's page", async () => {
  pageOf({
    ...usersOf([
      { id: ATLAS_ID, name: "Atlas", archived: false },
      { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2", name: "Old Atlas", archived: true },
    ]),
    [`/api/agents/${ATLAS_ID}`]: Promise.withResolvers<never>().promise,
    [`/api/agents/${ATLAS_ID}/rooms`]: Promise.withResolvers<never>().promise,
  });
  expect(await screen.findByRole("tab", { name: "Info" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("list", { name: "Operations" })).toBeVisible();

  await openUsedBy("Used by · 2");
  const list = screen.getByRole("list", { name: "Agents with this tool" });
  const rows = within(list).getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual(["Atlas", "Old AtlasArchived agent"]);
  const atlas = within(list).getByRole("link", { name: "Atlas" });
  expect(atlas).toHaveAttribute("href", `/library/agents/${ATLAS_ID}`);
  expect(fireEvent.click(atlas)).toBe(false);
  await waitFor(() => expect(window.location.pathname).toBe(`/library/agents/${ATLAS_ID}`));
});

// fails if: an operation whose schema no agent can be offered looks like the others, or the Owner is not told why
// (#1402)
it("an operation with a schema agents can't be offered says Not offered and why", async () => {
  const broken = { ...operation("list_teams", "read", true), problem: "The input schema is not an object at the top." };
  pageOf({ ...usersOf([]) }, { ...LINEAR, operations: [...LINEAR.operations, broken] });

  const row = await screen.findByRole("listitem", { name: "list_teams" });
  expect(within(row).getByText("Not offered")).toBeVisible();
  expect(
    within(row).getByText("Agents aren't offered it: the input schema is not an object at the top."),
  ).toBeVisible();
  const fine = screen.getByRole("listitem", { name: "list_issues" });
  expect(within(fine).queryByText("Not offered")).toBeNull();
});

// fails if: a Tool no agent has shows an empty Used by, or a failed reading of it hides the page or cannot be retried
it("a Tool no agent has says so in Used by, and a failed reading of it can be tried again", async () => {
  pageOf({
    [`/api/library/tools/${LINEAR.id}/agents`]: [
      { status: 503, body: { type: "about:blank", title: "No", status: 503, code: "service_unavailable" } },
      { status: 200, body: { agents: [] } },
    ],
  });
  expect(await screen.findByRole("heading", { level: 1, name: "Linear" })).toBeVisible();

  await openUsedBy("Used by");
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.queryByText("Not used yet")).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByRole("tab", { name: "Used by · 0" })).toBeVisible();
  expect(screen.getByText("Not used yet")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.queryByRole("list", { name: "Agents with this tool" })).toBeNull();
});

// fails if: leaving a Tool's page leaves the reading of its Used by alive
it("leaving a Tool's page cancels the reading of its Used by", async () => {
  const { api } = pageOf({ [`/api/library/tools/${LINEAR.id}/agents`]: Promise.withResolvers<never>().promise });
  await screen.findByRole("heading", { level: 1, name: "Linear" });
  const index = api.requests.indexOf(`GET /api/library/tools/${LINEAR.id}/agents`);
  expect(index).toBeGreaterThan(-1);

  cleanup();
  expect(api.signals[index]?.aborted).toBe(true);
});

// fails if: a session that ended while Used by was read does not sign the person out
it("a Tool's Used by read without a session signs the person out", async () => {
  pageOf({
    [`/api/library/tools/${LINEAR.id}/agents`]: {
      status: 401,
      body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
    },
  });
  expect(await screen.findByRole("heading", { name: "Welcome to Agora" })).toBeVisible();
});

const changesOf = (changes: unknown[]) => ({
  [`/api/library/tools/${LINEAR.id}/changes`]: { status: 200, body: { changes } },
});
const state = (description: string, access: "read" | "write" | "off") => ({
  description,
  inputSchema: { type: "object" },
  access,
});

// fails if: a Tool's Changes does not show what the daily refresh added, changed and removed, how a changed operation
// was before and after, or reads them before the tab is opened (#1407)
it("a Tool's Changes shows what the daily refresh found on the server, with how each changed operation was", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 2, 3, 12) });
  const { api } = pageOf(
    changesOf([
      {
        operation: "archive_issue",
        change: "added",
        before: null,
        after: state("Archive an issue", "write"),
        at: new Date(2026, 2, 2, 8).toISOString(),
      },
      {
        operation: "list_issues",
        change: "changed",
        before: state("List issues", "read"),
        after: state("List and archive issues", "write"),
        at: new Date(2026, 2, 2, 8).toISOString(),
      },
      {
        operation: "create_issue",
        change: "removed",
        before: state("Create an issue", "write"),
        after: null,
        at: new Date(2026, 2, 2, 8).toISOString(),
      },
    ]),
  );
  await screen.findByRole("heading", { level: 1, name: "Linear" });
  expect(api.requests).not.toContain(`GET /api/library/tools/${LINEAR.id}/changes`);

  await openUsedBy("Changes");

  const list = await screen.findByRole("list", { name: "Changes to the operations" });
  expect(
    within(list)
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual([
    "archive_issueAdded · Mar 2, 8:00 AMArchive an issueWrite",
    "list_issuesChanged · Mar 2, 8:00 AMBefore: List issues · ReadAfter: List and archive issues · Write",
    "create_issueRemoved · Mar 2, 8:00 AMCreate an issue",
  ]);
});

// fails if: a change of only the schema of an operation that already needed approval reads as nothing changed (#1407)
it("a change of only an operation's input schema shows the schema before and after", async () => {
  pageOf(
    changesOf([
      {
        operation: "create_issue",
        change: "changed",
        before: { description: "Create an issue", inputSchema: { type: "object" }, access: "write" },
        after: {
          description: "Create an issue",
          inputSchema: { type: "object", properties: { assignee: { type: "string" } } },
          access: "write",
        },
        at: new Date(2026, 2, 2, 8).toISOString(),
      },
    ]),
  );
  await openUsedBy("Changes");

  const row = within(await screen.findByRole("list", { name: "Changes to the operations" })).getByRole("listitem");
  expect(within(row).getByText("Input schema changed")).toBeVisible();
  expect(within(row).getByRole("figure", { name: "Input schema before" })).toHaveTextContent(
    'Before{ "type": "object" }',
  );
  expect(within(row).getByRole("figure", { name: "Input schema after" })).toHaveTextContent(/After.*"assignee"/);
});

// fails if: a Tool whose list never changed shows an empty Changes without saying so
it("a Tool whose list never changed says so in Changes", async () => {
  pageOf(changesOf([]));
  await openUsedBy("Changes");

  expect(await screen.findByText("No changes yet")).toBeVisible();
  expect(screen.queryByRole("list", { name: "Changes to the operations" })).toBeNull();
});

// fails if: the Tool page omits another year from its metadata, saved token or operation update
it.each([2025, 2027])("a Tool's page includes the year of a connection from %i", async (year) => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
  pageOf({}, { ...LINEAR, connectedAt: new Date(year, 9, 25, 10).toISOString() });

  expect(await screen.findByRole("heading", { level: 1, name: "Linear" })).toBeVisible();
  expect(screen.getByText(`Connected by Ana Lima on Oct 25, ${year} · agora-bot@acme.com`)).toBeVisible();
  expect(screen.getByText(`Saved on Oct 25, ${year}. Agora never shows it again.`)).toBeVisible();
  expect(screen.getByText(`Updated Oct 25, ${year}, 10:00 AM`)).toBeVisible();
});

// fails if: the page leaves out the address, that the token is kept and never shown, the audience, or an operation with
// its access and the server's hint
it("a Tool's page shows its address, the token only as saved, its audience and every operation", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
  pageOf({});

  expect(await screen.findByRole("heading", { level: 1, name: "Linear" })).toBeVisible();
  expect(screen.getByText("Active")).toBeVisible();
  expect(screen.getByText("Connected by Ana Lima on Oct 25 · agora-bot@acme.com")).toBeVisible();
  expect(screen.getByText("https://mcp.linear.app/mcp")).toBeVisible();
  expect(screen.getByText("Saved on Oct 25. Agora never shows it again.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Audience: Product docs" })).toBeVisible();
  expect(screen.getByText("Agents can use Linear only in the Rooms that have Product docs.")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Operations · 3" })).toBeVisible();
  expect(screen.getByText(/^Updated Oct 25, \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
  const create = screen.getByRole("listitem", { name: "create_issue" });
  expect(within(create).getByRole("radio", { name: "Write" })).toBeChecked();
  expect(within(create).getByText("Create a new issue in a team.")).toBeVisible();
  const list = screen.getByRole("listitem", { name: "list_issues" });
  expect(within(list).getByRole("radio", { name: "Read" })).toBeChecked();
  expect(within(list).getByText("Server: read-only")).toBeVisible();
});

// fails if: a change of access or of audience is not sent, or the page does not show what the API answered
it("an Owner marks an operation Read and changes the audience, and the page shows what the API kept", async () => {
  const marked = {
    ...LINEAR,
    operations: LINEAR.operations.map((each) => (each.name === "create_issue" ? { ...each, access: "read" } : each)),
  };
  const { api } = pageOf({
    [`PUT /api/library/tools/${LINEAR.id}/operations`]: { status: 200, body: marked },
    [`PUT /api/library/tools/${LINEAR.id}/audience`]: { status: 200, body: { ...marked, audience: null } },
  });

  const create = await screen.findByRole("listitem", { name: "create_issue" });
  fireEvent.click(within(create).getByRole("radio", { name: "Read" }));
  await waitFor(() => expect(within(create).getByRole("radio", { name: "Read" })).toBeChecked());
  fireEvent.pointerDown(screen.getByRole("button", { name: "Audience: Product docs" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Workspace" }));

  expect(await screen.findByRole("button", { name: "Audience: Workspace" })).toBeVisible();
  expect(api.bodies).toEqual([{ operations: [{ name: "create_issue", access: "read" }] }, { audience: null }]);
});

// fails if: a Tool whose token was refused reads Active, or does not say that agents can't use it anywhere
it("a Tool that needs reconnecting says so on its page, with Replace token first", async () => {
  pageOf({}, { ...LINEAR, needsReconnecting: true });

  expect(await screen.findByText("Needs reconnecting")).toBeVisible();
  expect(
    screen.getByText(
      "Linear refused the API key of agora-bot@acme.com. Agents can't use Linear in any Room until an Owner replaces the token.",
    ),
  ).toBeVisible();
  expect(screen.getByText("Refused by Linear")).toBeVisible();
  expect(screen.queryByText("Saved on Oct 25. Agora never shows it again.")).toBeNull();
});

// fails if: a Tool's list, refusal notice or Token row drops the year of a refusal from another year
it.each(["/library/tools", `/library/tools/${LINEAR.id}`])(
  "a Tool refused in another year includes its year at %s",
  async (path) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
    const tool = { ...REFUSED_LINEAR, needsReconnectingSince: new Date(2025, 9, 24, 10).toISOString() };
    renderApp(
      {
        "/api/me": SIGNED_IN,
        "/api/rooms": NO_ROOMS,
        "/api/collections": COLLECTIONS,
        "/api/library/tools": { status: 200, body: { tools: [tool] } },
        [`/api/library/tools/${LINEAR.id}`]: { status: 200, body: tool },
      },
      path,
    );

    if (path === "/library/tools") {
      expect(await screen.findByText("Since Oct 24, 2025 · agents can't use it")).toBeVisible();
    } else {
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Linear refused the API key of agora-bot@acme.com on Oct 24, 2025.",
      );
      expect(screen.getByText("Refused by Linear on Oct 24, 2025")).toBeVisible();
    }
  },
);

// fails if: the page of a Tool whose token was refused does not say on which day, in the notice and the Token row (#405)
it("a Tool that needs reconnecting tells on its page the day its token was refused", async () => {
  seenOn();
  pageOf({}, REFUSED_LINEAR);

  expect(
    await screen.findByText(
      "Linear refused the API key of agora-bot@acme.com on Oct 24. Agents can't use Linear in any Room until an Owner replaces the token.",
    ),
  ).toBeVisible();
  expect(screen.getByText("Refused by Linear on Oct 24")).toBeVisible();
});

// fails if: Replace token does not send the new key, keeps the dialog after the API took it, gives the refused key back,
// or the page keeps reading Needs reconnecting once the new key works
it("Replace token sends the new key; refused, it clears the field and the old one stays; taken, the page is Active", async () => {
  const { api } = pageOf(
    {
      [`POST /api/library/tools/${LINEAR.id}/token`]: [
        problem(422, "tool_token_refused"),
        { status: 200, body: LINEAR },
      ],
    },
    { ...LINEAR, needsReconnecting: true },
  );

  fireEvent.click(await screen.findByRole("button", { name: "Replace token" }));
  const dialog = await screen.findByRole("dialog", { name: "Replace token" });
  expect(within(dialog).getByLabelText("Account")).toHaveValue("agora-bot@acme.com");
  fireEvent.change(within(dialog).getByLabelText("API key"), { target: { value: "lin_api_wrong" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Replace token" }));
  expect(
    await within(dialog).findByText(
      "Linear refused this API key too, so the old one stays. Check that you copied all of it.",
    ),
  ).toBeVisible();
  expect(within(dialog).getByLabelText("API key")).toHaveValue("");
  fireEvent.change(within(dialog).getByLabelText("API key"), { target: { value: TOKEN } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Replace token" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Active")).toBeVisible();
  expect(api.bodies).toEqual([{ token: "lin_api_wrong" }, { token: TOKEN }]);
  expect(document.body.innerHTML).not.toContain(TOKEN);
});

// fails if: Update list does not read the operations again, a new one is not marked New with its class, or the one
// the server stopped offering is not named
it("Update list asks for the key again, marks the new operations New, and names the one that left", async () => {
  const updated = {
    ...LINEAR,
    operations: [
      operation("archive_issue", "write", false, "Archive an issue."),
      ...LINEAR.operations.filter((each) => each.name !== "get_issue"),
    ],
  };
  const { api } = pageOf({ [`POST /api/library/tools/${LINEAR.id}/token`]: { status: 200, body: updated } });

  fireEvent.click(await screen.findByRole("button", { name: "Update list" }));
  const dialog = await screen.findByRole("dialog", { name: "Update list" });
  fireEvent.change(within(dialog).getByLabelText("API key"), { target: { value: TOKEN } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Update list" }));

  expect(
    await screen.findByText(
      "Linear offers 1 new operation, archive_issue. Check the class Agora suggested. get_issue isn't offered anymore, so agents can't use it.",
    ),
  ).toBeVisible();
  const archive = screen.getByRole("listitem", { name: "archive_issue" });
  expect(within(archive).getByText("New")).toBeVisible();
  expect(within(archive).getByRole("radio", { name: "Write" })).toBeChecked();
  expect(screen.queryByRole("listitem", { name: "get_issue" })).toBeNull();
  expect(screen.getByText("Updated just now")).toBeVisible();
  expect(api.bodies).toEqual([{ token: TOKEN }]);
  expect(document.body.innerHTML).not.toContain(TOKEN);
});

// fails if: an Update list that brings nothing new does not say so
it("Update list with the same operations says the Tool offers no new ones", async () => {
  pageOf({ [`POST /api/library/tools/${LINEAR.id}/token`]: { status: 200, body: LINEAR } });

  fireEvent.click(await screen.findByRole("button", { name: "Update list" }));
  const dialog = await screen.findByRole("dialog", { name: "Update list" });
  fireEvent.change(within(dialog).getByLabelText("API key"), { target: { value: TOKEN } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Update list" }));

  expect(await screen.findByText("Linear offers no new operations.")).toBeVisible();
});

// fails if: Remove tool does not ask first, does not retire the Tool, or leaves the page on a Tool that is gone
it("Remove tool asks first, retires the Tool and goes back to the list", async () => {
  const { api } = pageOf({
    [`DELETE /api/library/tools/${LINEAR.id}`]: { status: 204, body: null },
    "/api/library/tools": NO_TOOLS,
  });

  fireEvent.click(await screen.findByRole("button", { name: "Remove tool" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Remove Linear?" });
  expect(
    within(confirm).getByText(
      "Agents stop using it in every Room right away, and approvals waiting for it won't run. Its token is deleted, and what agents already did in Linear stays there. This can't be undone.",
    ),
  ).toBeVisible();
  fireEvent.click(within(confirm).getByRole("button", { name: "Remove tool" }));

  expect(await screen.findByRole("heading", { name: "No Tools yet" })).toBeVisible();
  expect(window.location.pathname).toBe("/library/tools");
  expect(api.requests).toContain(`DELETE /api/library/tools/${LINEAR.id}`);
});

// fails if: a Tool that does not exist, or was retired, shows anything but Page not found
it("a Tool the API does not find reads Page not found", async () => {
  pageOf({ [`/api/library/tools/${LINEAR.id}`]: problem(404, "not_found") });

  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Go to Tools" })).toBeVisible();
});

// fails if: Replace token on a row of the list does not replace it, or the row keeps reading Needs reconnecting
it("Replace token from the list's row turns the Tool Active again", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/tools": { status: 200, body: { tools: [{ ...LINEAR, needsReconnecting: true }] } },
      [`POST /api/library/tools/${LINEAR.id}/token`]: { status: 200, body: LINEAR },
    },
    "/library/tools",
  );

  const row = await screen.findByRole("listitem", { name: "Linear" });
  fireEvent.click(within(row).getByRole("button", { name: "Replace token" }));
  const dialog = await screen.findByRole("dialog", { name: "Replace token" });
  fireEvent.change(within(dialog).getByLabelText("API key"), { target: { value: TOKEN } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Replace token" }));

  await waitFor(() => expect(within(row).getByText("Active")).toBeVisible());
  expect(api.bodies).toEqual([{ token: TOKEN }]);
});

// fails if: a Tool page has no recovery action or retry repeats the successful audience reading
it("a Tool page retries only its failed reading", async () => {
  const api = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [`/api/library/tools/${LINEAR.id}`]: [
        { status: 503, body: {} },
        { status: 200, body: LINEAR },
      ],
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
    },
    `/library/tools/${LINEAR.id}`,
  );
  await screen.findByRole("alert");
  const before = api.api.requests.length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Linear" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.api.requests.slice(before)).toEqual([`GET /api/library/tools/${LINEAR.id}`]);
});

// fails if: a Tool key change retains the previous Tool or its failed reading
it.each(["loaded", "failed"])("a Tool key change clears the previous %s result while waiting", async (previous) => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({
    [`/api/library/tools/${LINEAR.id}`]:
      previous === "loaded" ? { status: 200, body: LINEAR } : { status: 503, body: {} },
    [`/api/library/tools/${DOCS_SEARCH.id}`]: [held.promise, { status: 200, body: DOCS_SEARCH }],
    "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
  });
  const props = {
    client: createApiClient({ fetch: api.fetch }),
    failureText: () => "Couldn't load this.",
    onSignedOut: () => undefined,
    onBack: () => undefined,
    onRemoved: () => undefined,
    navigate: () => undefined,
    returned: null,
    onOpenAgent: () => undefined,
  };
  const view = render(<ToolPage {...props} toolId={LINEAR.id} />);
  if (previous === "loaded") await screen.findByRole("heading", { name: "Linear" });
  else await screen.findByRole("alert");
  view.rerender(<ToolPage {...props} toolId={DOCS_SEARCH.id} />);
  // #429: its Used by is read for the Tool now shown too.
  await waitFor(() => expect(api.requests).toContain(`GET /api/library/tools/${DOCS_SEARCH.id}/agents`));
  expect(screen.queryByRole("heading", { name: "Linear" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(view.container.querySelector('[data-slot="skeleton"]')).toBeVisible();
  await act(async () => held.resolve({ status: 503, body: {} }));
  await screen.findByRole("alert");
  const before = api.requests.length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Docs search" });
  // fails if: retry still reads the previous Tool or repeats an unrelated reading
  expect(api.requests.slice(before)).toEqual([`GET /api/library/tools/${DOCS_SEARCH.id}`]);
});

// fails if: leaving the Tool's setup leaves its audience Collections reading alive
it("leaving Tool setup cancels its audience reading", async () => {
  const { api } = await openAdd({
    "/api/library/tools": NO_TOOLS,
    "POST /api/library/tools": { status: 201, body: CONNECTED },
    "/api/collections": Promise.withResolvers<never>().promise,
  });
  type("Token", TOKEN);
  type("Account", "agora-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Set up connection" }));
  await screen.findByRole("dialog", { name: "Set up Linear" });
  const index = api.requests.indexOf("GET /api/collections");
  expect(index).toBeGreaterThan(-1);
  cleanup();
  expect(api.signals[index]?.aborted).toBe(true);
  await act(async () => undefined);
});
