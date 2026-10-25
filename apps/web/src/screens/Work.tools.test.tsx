import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar, USER, WORKSPACE } from "../testing/render-app.tsx";

// #390: Library → Tools as design/379-tools draws it, against the API faked at the network edge.

const AS_MEMBER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };
const ANA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a5d1", name: "Ana Lima" };
const PRODUCT_DOCS = { collectionId: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a7c1", name: "Product docs" };

const operation = (name: string, access: "read" | "write", readOnlyHint: boolean, description: string | null = null) => ({
  name,
  description,
  inputSchema: { type: "object" },
  access,
  readOnlyHint,
});

const LINEAR = {
  id: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c1",
  name: "Linear",
  serverUrl: "https://mcp.linear.app/mcp",
  audience: PRODUCT_DOCS,
  account: { name: "agora-bot@acme.com" },
  connectedBy: ANA,
  connectedAt: "2026-10-25T13:14:00.000Z",
  needsReconnecting: false,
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
  audience: null,
  account: { name: "docs-bot@acme.com" },
  connectedBy: ANA,
  connectedAt: "2026-10-22T10:00:00.000Z",
  needsReconnecting: false,
  operations: [operation("search", "read", true)],
};
const NO_TOOLS = { status: 200, body: { tools: [] } };

// fails if: the list leaves out the audience, who connected it with which account, how many operations only read, or
// the state
it("an Owner sees each Tool with its audience, who connected it, its operations and state", async () => {
  renderApp(
    { "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "/api/library/tools": { status: 200, body: { tools: [LINEAR, DOCS_SEARCH] } } },
    "/library/tools",
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Tools" })).toBeVisible();
  const linear = await screen.findByRole("listitem", { name: "Linear" });
  expect(within(linear).getByText("Connected by Ana Lima on Oct 25, 2026 · agora-bot@acme.com")).toBeVisible();
  expect(within(linear).getByText("Product docs")).toBeVisible();
  expect(within(linear).getByText("Active")).toBeVisible();
  expect(within(linear).getByText("3 operations · 2 Read")).toBeVisible();
  expect(within(linear).getByRole("button", { name: "Manage" })).toBeVisible();
  const docs = screen.getByRole("listitem", { name: "Docs search" });
  expect(within(docs).getByText("Workspace")).toBeVisible();
  expect(within(docs).getByText("1 operation · 1 Read")).toBeVisible();
});

// fails if: the empty list does not say so, or offers Add tool twice (the header's and the empty state's)
it("an empty list says No tools yet and offers Add tool", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "/api/library/tools": NO_TOOLS }, "/library/tools");

  expect(await screen.findByRole("heading", { name: "No tools yet" })).toBeVisible();
  expect(
    screen.getByText(
      "Connect Linear or another MCP server with a shared account. Then choose who can use it, and which of its operations only read.",
    ),
  ).toBeVisible();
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

// fails if: Library hides Tools from an Owner, or the sidebar does not lead there
it("an Owner finds Tools in Library, after Collections", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/tools": NO_TOOLS,
      "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
      "/api/agents/models": { status: 200, body: { models: [] } },
    },
    "/library/agents",
  );

  const library = within(await screen.findByRole("navigation", { name: "Sidebar" })).getByRole("list", {
    name: "Library",
  });
  expect(
    within(library)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Agents", "Connections", "Collections", "Tools"]);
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

const addDialog = () => screen.getByRole("dialog", { name: "Add tool" });
const type = (label: string, value: string) =>
  fireEvent.change(within(addDialog()).getByLabelText(label), { target: { value } });

async function openAdd(routes: Parameters<typeof renderApp>[0]) {
  const rendered = renderApp(
    { "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "/api/collections": COLLECTIONS, ...routes },
    "/library/tools",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add tool" }));
  return rendered;
}

// fails if: Connect does not send Linear's address with the token and the account, step two marks any operation Read by
// itself or hides the server's hint, Add tool does not save the audience and the operations marked, or the token shows
// again anywhere after it was sent
it("adding Linear: every operation arrives Needs approval with the server's hint, and the token never shows again", async () => {
  const { api } = await openAdd({
    "/api/library/tools": [NO_TOOLS, { status: 200, body: { tools: [LINEAR] } }],
    "POST /api/library/tools": { status: 201, body: CONNECTED },
    [`PUT /api/library/tools/${LINEAR.id}/audience`]: { status: 200, body: { ...CONNECTED, audience: PRODUCT_DOCS } },
    [`PUT /api/library/tools/${LINEAR.id}/operations`]: { status: 200, body: LINEAR },
  });

  expect(within(addDialog()).getByRole("radio", { name: /Linear/ })).toBeChecked();
  expect(within(addDialog()).getByText("https://mcp.linear.app/mcp")).toBeVisible();
  type("API key", TOKEN);
  type("Account", "agora-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Connect" }));

  const setUp = await screen.findByRole("dialog", { name: "Set up Linear" });
  expect(within(setUp).getByText("Linear offers 3 operations. Choose where agents can use them and which ones only read.")).toBeVisible();
  expect(within(setUp).getByText("0 of 3 marked Read")).toBeVisible();
  for (const name of ["create_issue", "get_issue", "list_issues"]) {
    const row = within(setUp).getByRole("listitem", { name });
    expect(within(row).getByRole("radio", { name: "Needs approval" })).toBeChecked();
    expect(within(row).getByRole("radio", { name: "Read" })).not.toBeChecked();
  }
  expect(within(within(setUp).getByRole("listitem", { name: "list_issues" })).getByText("Server: read-only")).toBeVisible();
  expect(within(within(setUp).getByRole("listitem", { name: "create_issue" })).queryByText("Server: read-only")).toBeNull();
  expect(document.body.innerHTML).not.toContain(TOKEN);

  fireEvent.click(within(within(setUp).getByRole("listitem", { name: "list_issues" })).getByRole("radio", { name: "Read" }));
  expect(within(setUp).getByText("1 of 3 marked Read")).toBeVisible();
  fireEvent.pointerDown(within(setUp).getByRole("button", { name: "Audience: Workspace" }), { button: 0, ctrlKey: false });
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

// fails if: another MCP server is not sent by the name and address typed
it("adding another MCP server sends the name and address typed, with its token", async () => {
  const docs = { ...DOCS_SEARCH, operations: [operation("search", "write", true)] };
  const { api } = await openAdd({
    "/api/library/tools": NO_TOOLS,
    "POST /api/library/tools": { status: 201, body: docs },
  });

  fireEvent.click(within(addDialog()).getByRole("radio", { name: /Other MCP server/ }));
  type("Name", "Docs search");
  type("Address", "https://mcp.docs.acme.com/mcp");
  type("Token", TOKEN);
  type("Account", "docs-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Connect" }));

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

const problem = (status: number, code: string) => ({ status, body: { type: "about:blank", title: "No", status, code } });

// fails if: a refusal of the server is not shown where the design puts it, or a refused token stays in its field
it.each([
  {
    code: "tool_token_refused",
    reply: problem(422, "tool_token_refused"),
    field: "API key",
    text: "Linear refused this API key, so nothing was saved. Create a new one signed in as the dedicated account, and paste it here.",
  },
  {
    code: "tool_server_unavailable",
    reply: problem(503, "tool_server_unavailable"),
    field: null,
    text: "mcp.linear.app didn't answer as an MCP server. Check the address, or try again.",
  },
])("Connect refused with $code says so and keeps the dialog open", async ({ reply, field, text }) => {
  await openAdd({ "/api/library/tools": NO_TOOLS, "POST /api/library/tools": reply });

  type("API key", TOKEN);
  type("Account", "agora-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Connect" }));

  expect(await within(addDialog()).findByText(text)).toBeVisible();
  expect(within(addDialog()).getByLabelText("API key")).toHaveValue(field === "API key" ? "" : TOKEN);
  expect(within(addDialog()).getByLabelText("Account")).toHaveValue("agora-bot@acme.com");
});

// fails if: an address the API refuses is not marked on the Address field
it("an address the API refuses is marked on Address", async () => {
  await openAdd({ "/api/library/tools": NO_TOOLS, "POST /api/library/tools": problem(422, "tool_server_refused") });

  fireEvent.click(within(addDialog()).getByRole("radio", { name: /Other MCP server/ }));
  type("Name", "Docs search");
  type("Address", "http://10.0.4.12:8080/mcp");
  type("Token", TOKEN);
  type("Account", "docs-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Connect" }));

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
  type("API key", TOKEN);
  type("Account", "agora-bot@acme.com");
  fireEvent.click(within(addDialog()).getByRole("button", { name: "Connect" }));

  const setUp = await screen.findByRole("dialog", { name: "Set up Linear" });
  fireEvent.click(within(setUp).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(api.requests).toContain(`DELETE /api/library/tools/${LINEAR.id}`));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
