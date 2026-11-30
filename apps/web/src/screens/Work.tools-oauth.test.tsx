import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN } from "../testing/render-app.tsx";

// #622: an Owner connects a Tool by signing in at its server (OAuth), comes back to it, and reconnects it the same way,
// against the API faked at the network edge.

afterEach(cleanup);

const ANA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a5d1", name: "Ana Lima" };
const TOOL_ID = "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c1";
const AUTHORIZE = "https://mcp.linear.app/authorize?state=s";
const LINEAR = {
  id: TOOL_ID,
  name: "Linear",
  serverUrl: "https://mcp.linear.app/mcp",
  audience: null,
  account: { name: "Linear" },
  connectedBy: ANA,
  connectedAt: "2026-10-25T13:14:00.000Z",
  needsReconnecting: false,
  needsReconnectingSince: null,
  authMethod: "oauth" as const,
  accountMode: "shared",
  connectedAccounts: 0,
  operations: [
    {
      name: "list_issues",
      description: null,
      inputSchema: { type: "object" },
      access: "write",
      readOnlyHint: true,
      problem: null,
    },
  ],
};
const REFUSED = { ...LINEAR, needsReconnecting: true, needsReconnectingSince: "2026-10-24T10:30:00.000Z" };
const COLLECTIONS = { status: 200, body: { collections: [], canCreate: true } };
const BASE = { "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "/api/collections": COLLECTIONS };
const START = { status: 200, body: { authorizationUrl: AUTHORIZE } };
const entry = (id: string, name: string, more: { available?: boolean; tool?: unknown } = {}) => ({
  id,
  name,
  description: `${name} things.`,
  serverUrl: `https://mcp.${id}.test/mcp`,
  available: more.available ?? true,
  tool: more.tool ?? null,
});
const LINEAR_ENTRY = { ...entry("linear", "Linear"), serverUrl: "https://mcp.linear.app/mcp" };
const CATALOG = { status: 200, body: { items: [LINEAR_ENTRY] } };

/** Add tool, and `name` chosen in its catalog. */
async function choose(name: string) {
  if (screen.queryByRole("dialog", { name: "Add tools" }) === null) {
    fireEvent.click(await screen.findByRole("button", { name: "Add tool" }));
  }
  const card = await within(screen.getByRole("dialog", { name: "Add tools" })).findByRole("listitem", { name });
  fireEvent.click(within(card).getByRole("button"));
}

// fails if: Add tool does not sign in by default, does not say it is opening the sign-in, sends anything but the server
// asked for, or does not leave for it
it("Add tool signs in at Linear by default: Set up connection asks the API and leaves for the server", async () => {
  const started = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api, visited } = renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [] } },
      "/api/library/tools/catalog": CATALOG,
      "POST /api/library/tools/oauth/start": started.promise,
    },
    "/library/tools",
  );
  await choose("Linear");
  // #708: configured in a dialog of its own, as Dust's: signing in with the shared account by default.
  const dialog = screen.getByRole("dialog", { name: "Configure Linear" });

  expect(within(dialog).getByRole("radio", { name: /^Shared account/ })).toBeChecked();
  expect(within(dialog).getByRole("radio", { name: /^Personal accounts/ })).not.toBeChecked();
  // #717: a server of the catalog connects by signing in alone.
  expect(within(dialog).queryByRole("button", { name: "Use a token instead" })).toBeNull();
  expect(within(dialog).queryByLabelText("Token")).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Set up connection" }));
  expect(await within(dialog).findByRole("button", { name: "Opening the sign-in…" })).toBeDisabled();
  expect(within(dialog).getByRole("status")).toHaveTextContent("Opening the sign-in of Linear…");
  started.resolve(START);

  await waitFor(() => expect(visited).toEqual([AUTHORIZE]));
  expect(api.bodies.at(-1)).toEqual({
    name: "Linear",
    serverUrl: "https://mcp.linear.app/mcp",
    audience: null,
    accountMode: "shared",
  });
});

// fails if: the refusal of a server signing in elsewhere than the catalog says is not shown, or blamed on the address
it("a server whose sign-in is not the catalog's says so in the dialog, and nothing leaves", async () => {
  const detail =
    "This server signs in somewhere else than the catalog says. Check the address, or connect it with an API key.";
  const { visited } = renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [] } },
      "/api/library/tools/catalog": CATALOG,
      "POST /api/library/tools/oauth/start": {
        status: 422,
        body: { type: "about:blank", title: "No", status: 422, code: "tool_server_refused", detail },
      },
    },
    "/library/tools",
  );
  await choose("Linear");
  fireEvent.click(screen.getByRole("button", { name: "Set up connection" }));

  expect(await within(screen.getByRole("dialog", { name: "Configure Linear" })).findByText(detail)).toBeVisible();
  expect(visited).toEqual([]);
});

// fails if: the return does not land on the Tool with what happened, or the query stays in the address
it("the return with connected lands on the Tool's page, says it is connected, and leaves the address clean", async () => {
  renderApp(
    { ...BASE, [`/api/library/tools/${TOOL_ID}`]: { status: 200, body: LINEAR } },
    `/library/tools?connected=${TOOL_ID}`,
  );

  expect(await screen.findByRole("heading", { name: "Linear" })).toBeVisible();
  expect(
    screen.getByText(
      "Linear is connected with the shared account you signed in with. Agora suggested what each operation does, every active agent can use it at Read and write, and in every Room of the workspace until you choose an audience. Check both on this page.",
    ),
  ).toBeVisible();
  expect(window.location.pathname).toBe(`/library/tools/${TOOL_ID}`);
  expect(window.location.search).toBe("");
});

// fails if: a refused return lands without saying why, or says it in another words than the code means
it("the return with an error lands on the list and says why nothing changed", async () => {
  renderApp(
    { ...BASE, "/api/library/tools": { status: 200, body: { tools: [LINEAR] } } },
    "/library/tools?error=oauth_denied",
  );

  expect(
    await screen.findByText("The server didn't give Agora access, so nothing changed. Try again and choose Allow."),
  ).toBeVisible();
  expect(within(await screen.findByRole("listitem", { name: "Linear" })).getByText("Shared")).toBeVisible();
});

// fails if: a Tool connected by sign-in that needs reconnecting offers Replace token, or Reconnect does not leave for
// the server's sign-in of that Tool
it("a Tool connected by sign-in that needs reconnecting offers Reconnect, on its row and its page", async () => {
  const { api, visited } = renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [REFUSED] } },
      [`/api/library/tools/${TOOL_ID}`]: { status: 200, body: REFUSED },
      [`POST /api/library/tools/${TOOL_ID}/reconnect`]: [START, START],
    },
    "/library/tools",
  );
  const row = await screen.findByRole("listitem", { name: "Linear" });

  expect(within(row).queryByRole("button", { name: "Replace token" })).toBeNull();
  fireEvent.click(within(row).getByRole("button", { name: "Reconnect" }));
  await waitFor(() => expect(visited).toEqual([AUTHORIZE]));

  window.history.pushState(null, "", `/library/tools/${TOOL_ID}`);
  cleanup();
  const page = renderApp(
    {
      ...BASE,
      [`/api/library/tools/${TOOL_ID}`]: { status: 200, body: REFUSED },
      [`POST /api/library/tools/${TOOL_ID}/reconnect`]: START,
    },
    `/library/tools/${TOOL_ID}`,
  );
  await screen.findByRole("heading", { name: "Linear" });
  expect(screen.queryByRole("button", { name: "Replace token" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Update list" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
  await waitFor(() => expect(page.visited).toEqual([AUTHORIZE]));
  expect(api.requests).toContain(`POST /api/library/tools/${TOOL_ID}/reconnect`);
});

// fails if: the catalog does not show each server's state, lets a server without its app be chosen, or its search
// leaves out a server that matches
it("the catalog shows Connected, Reconnect and Not set up, and its search filters by name and description", async () => {
  const items = [
    entry("linear", "Linear", { tool: { id: TOOL_ID, needsReconnecting: false, authMethod: "oauth" } }),
    entry("notion", "Notion", { tool: { id: TOOL_ID, needsReconnecting: true, authMethod: "oauth" } }),
    entry("github", "GitHub", { available: false }),
    entry("canva", "Canva"),
  ];
  renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [] } },
      "/api/library/tools/catalog": { status: 200, body: { items } },
    },
    "/library/tools",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add tool" }));
  const dialog = screen.getByRole("dialog", { name: "Add tools" });
  const card = async (name: string) => within(dialog).findByRole("listitem", { name });

  expect(within(await card("Linear")).getByText("Connected")).toBeVisible();
  expect(within(await card("Notion")).getByText("Reconnect")).toBeVisible();
  expect(within(await card("GitHub")).getByText("Not set up")).toBeVisible();
  expect(within(await card("Canva")).queryByText(/Connected|Not set up/)).toBeNull();
  expect(within(await card("Canva")).getByRole("presentation")).toHaveAttribute("src", "/assets/providers/canva.svg");
  // #708: only the badge on the card; why shows on a click, which opens nothing to configure.
  expect(within(dialog).queryByText(/isn't set up for signing in/)).toBeNull();
  fireEvent.click(within(await card("GitHub")).getByRole("button"));
  expect(within(dialog).getByRole("alert")).toHaveTextContent(
    "GitHub isn't set up for signing in yet. Ask whoever runs Agora to register it, or add it with Add MCP server and a token.",
  );
  expect(screen.queryByRole("dialog", { name: "Configure GitHub" })).toBeNull();
  fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search tools" }), {
    target: { value: "canva THINGS" },
  });
  expect(
    within(dialog)
      .getAllByRole("listitem")
      .map((each) => each.getAttribute("aria-label")),
  ).toEqual(["Canva"]);
});

// fails if: the search does not say how many tools it leaves, or nothing when none matches (#623, #708)
it("the catalog's search says how many tools it shows, and when none matches", async () => {
  renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [] } },
      "/api/library/tools/catalog": {
        status: 200,
        body: { items: [entry("linear", "Linear"), entry("canva", "Canva")] },
      },
    },
    "/library/tools",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add tool" }));
  const dialog = screen.getByRole("dialog", { name: "Add tools" });
  expect(await within(dialog).findByRole("status")).toHaveTextContent("2 tools");
  const search = within(dialog).getByRole("searchbox", { name: "Search tools" });

  fireEvent.change(search, { target: { value: "canva" } });
  expect(within(dialog).getByRole("status")).toHaveTextContent("1 tool");
  fireEvent.change(search, { target: { value: " zzz " } });
  expect(within(dialog).getByRole("status")).toHaveTextContent('No tool matches "zzz".');
});

// fails if: Cancel closes the whole catalog instead of going back to it, Add MCP server does not ask for the server's
// name and address, or does not switch between signing in and a token (#708; #717: only Add MCP server has a token)
it("configuring goes back to the catalog on Cancel, and Add MCP server switches between signing in and a token", async () => {
  renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [] } },
      "/api/library/tools/catalog": CATALOG,
    },
    "/library/tools",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add tool" }));
  fireEvent.change(within(screen.getByRole("dialog", { name: "Add tools" })).getByRole("searchbox"), {
    target: { value: "lin" },
  });
  await choose("Linear");
  const configure = screen.getByRole("dialog", { name: "Configure Linear" });
  // The catalog's server is known: no name nor address to type.
  expect(within(configure).queryByLabelText("Name")).toBeNull();
  fireEvent.click(within(configure).getByRole("radio", { name: /^Personal accounts/ }));
  fireEvent.click(within(configure).getByRole("radio", { name: /^Shared account/ }));
  expect(within(configure).getByRole("radio", { name: /^Personal accounts/ })).not.toBeChecked();

  expect(within(configure).queryByRole("button", { name: "Use a token instead" })).toBeNull();
  fireEvent.click(within(configure).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Configure Linear" })).toBeNull());
  const catalog = screen.getByRole("dialog", { name: "Add tools" });
  expect(within(catalog).getByRole("searchbox")).toHaveValue("lin");
  fireEvent.click(within(catalog).getByRole("button", { name: "Add MCP server" }));
  const custom = screen.getByRole("dialog", { name: "Add MCP server" });
  expect(within(custom).getByLabelText("Name")).toBeVisible();
  expect(within(custom).getByLabelText("Address")).toBeVisible();
  fireEvent.change(within(custom).getByLabelText("Name"), { target: { value: "Docs" } });
  fireEvent.click(within(custom).getByRole("button", { name: "Use a token instead" }));
  const key = within(custom).getByLabelText("Token");
  expect(key).toHaveAttribute("type", "password");
  expect(key).toHaveAttribute("placeholder", "Paste the token");
  expect(key).toHaveAccessibleDescription(
    "Create it in Docs, signed in as a dedicated account. Agora keeps it in its vault and never shows it again.",
  );
  const account = within(custom).getByLabelText("Account");
  expect(account).toHaveAttribute("placeholder", "agora-bot@acme.com");
  expect(account).toHaveAccessibleDescription("Whose token it is. People see it, so they know who acts in Docs.");
  expect(within(custom).queryByRole("radio")).toBeNull();
  fireEvent.click(within(custom).getByRole("button", { name: "Sign in instead" }));
  expect(within(custom).queryByLabelText("Token")).toBeNull();
  expect(within(custom).getByRole("radio", { name: /^Shared account/ })).toBeChecked();
  fireEvent.click(within(custom).getByRole("button", { name: "Cancel" }));

  // Escape on the catalog closes Add tool.
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add MCP server" })).toBeNull());
  fireEvent.keyDown(within(screen.getByRole("dialog", { name: "Add tools" })).getByRole("searchbox"), {
    key: "Escape",
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

// fails if: the catalog shows a list or a count before it is read, or its failure is not said with a way to read it
// again (#623)
it("the catalog shows a skeleton while it is read, says when it failed, and Try again reads it", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [] } },
      "/api/library/tools/catalog": [held.promise, CATALOG],
    },
    "/library/tools",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add tool" }));
  const dialog = screen.getByRole("dialog", { name: "Add tools" });
  const skeleton = () => dialog.querySelector('[data-slot="skeleton"]');

  expect(skeleton()).not.toBeNull();
  expect(within(dialog).queryByRole("list")).toBeNull();
  expect(within(dialog).queryByRole("status")).toBeNull();
  held.resolve({
    status: 503,
    body: { type: "about:blank", title: "No", status: 503, code: "service_unavailable" },
  });

  const retry = await within(dialog).findByRole("button", { name: "Try again" });
  expect(skeleton()).toBeNull();
  fireEvent.click(retry);
  expect(await within(dialog).findByRole("listitem", { name: "Linear" })).toBeVisible();
  expect(skeleton()).toBeNull();
  expect(within(dialog).queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: a Reconnect of the catalog that failed does not say why, or the card stays waiting for it
it("a Reconnect in the catalog the API refuses says why, and the card can be clicked again", async () => {
  const tool = { id: TOOL_ID, needsReconnecting: true, authMethod: "oauth" };
  renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [] } },
      "/api/library/tools/catalog": { status: 200, body: { items: [entry("notion", "Notion", { tool })] } },
      [`POST /api/library/tools/${TOOL_ID}/reconnect`]: {
        status: 422,
        body: {
          type: "about:blank",
          title: "No",
          status: 422,
          code: "tool_server_refused",
          detail: "serverUrl: Use the https address of a public MCP server.",
        },
      },
    },
    "/library/tools",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add tool" }));
  const dialog = screen.getByRole("dialog", { name: "Add tools" });
  expect(within(dialog).queryByRole("alert")).toBeNull();

  fireEvent.click(within(await within(dialog).findByRole("listitem", { name: "Notion" })).getByRole("button"));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Agora connects only to https addresses on the public internet.",
  );
  expect(within(within(dialog).getByRole("listitem", { name: "Notion" })).getByRole("button")).toBeEnabled();
});

// fails if: a server of the catalog without a sign-in Agora can use is not told apart, or points to a token its dialog
// does not offer (#717: it points to Add MCP server)
it("a server of the catalog without a sign-in Agora can use says to add it with Add MCP server", async () => {
  const { visited } = renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [] } },
      "/api/library/tools/catalog": CATALOG,
      "POST /api/library/tools/oauth/start": {
        status: 422,
        body: { type: "about:blank", title: "No", status: 422, code: "tool_oauth_unavailable", detail: "No." },
      },
    },
    "/library/tools",
  );
  await choose("Linear");
  fireEvent.click(screen.getByRole("button", { name: "Set up connection" }));

  expect(
    await within(screen.getByRole("dialog", { name: "Configure Linear" })).findByText(
      "Linear doesn't offer a sign-in Agora can use. Add it with Add MCP server and a token of the shared account.",
    ),
  ).toBeVisible();
  expect(visited).toEqual([]);
});

// fails if: a server added by its address without a sign-in Agora can use does not point to its token (#717)
it("a server added by its address without a sign-in Agora can use says to use a token instead", async () => {
  renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [] } },
      "/api/library/tools/catalog": CATALOG,
      "POST /api/library/tools/oauth/start": {
        status: 422,
        body: { type: "about:blank", title: "No", status: 422, code: "tool_oauth_unavailable", detail: "No." },
      },
    },
    "/library/tools",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add tool" }));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Add tools" })).getByRole("button", { name: "Add MCP server" }),
  );
  const custom = screen.getByRole("dialog", { name: "Add MCP server" });
  fireEvent.change(within(custom).getByLabelText("Name"), { target: { value: "Docs" } });
  fireEvent.change(within(custom).getByLabelText("Address"), { target: { value: "https://mcp.docs.acme.com/mcp" } });
  fireEvent.click(within(custom).getByRole("button", { name: "Set up connection" }));

  expect(
    await within(custom).findByText(
      "Docs doesn't offer a sign-in Agora can use. Choose Use a token instead, and paste one of the shared account.",
    ),
  ).toBeVisible();
});

// fails if: a Connected server of the catalog does not open its Tool
it("a Connected server opens its Tool", async () => {
  // Connected before its sign-in stopped being set up: Connected, not Not set up, and still its Tool on a click.
  const tool = { id: TOOL_ID, needsReconnecting: false, authMethod: "oauth" };
  const items = [entry("notion", "Notion", { tool, available: false })];
  const { visited } = renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [] } },
      "/api/library/tools/catalog": { status: 200, body: { items } },
      [`/api/library/tools/${TOOL_ID}`]: { status: 200, body: LINEAR },
    },
    "/library/tools",
  );

  fireEvent.click(await screen.findByRole("button", { name: "Add tool" }));
  const card = await within(screen.getByRole("dialog", { name: "Add tools" })).findByRole("listitem", {
    name: "Notion",
  });
  expect(within(card).getByText("Connected")).toBeVisible();
  expect(within(card).queryByText("Not set up")).toBeNull();
  fireEvent.click(within(card).getByRole("button"));

  expect(await screen.findByRole("heading", { name: "Linear" })).toBeVisible();
  expect(window.location.pathname).toBe(`/library/tools/${TOOL_ID}`);
  expect(visited).toEqual([]);
});

// fails if: the guard's refusal of the address reaches people with the name of its field (#622 review)
it("a Reconnect the guard refuses says why in words, without the field's name", async () => {
  const detail = "serverUrl: Use the https address of a public MCP server.";
  renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [REFUSED] } },
      [`POST /api/library/tools/${TOOL_ID}/reconnect`]: {
        status: 422,
        body: { type: "about:blank", title: "No", status: 422, code: "tool_server_refused", detail },
      },
    },
    "/library/tools",
  );
  const row = await screen.findByRole("listitem", { name: "Linear" });

  fireEvent.click(within(row).getByRole("button", { name: "Reconnect" }));

  expect(await screen.findByText("Agora connects only to https addresses on the public internet.")).toBeVisible();
  expect(screen.queryByText(detail)).toBeNull();
});

// fails if: a Tool connected with a token that needs reconnecting sends the Owner to a sign-in it does not have, or the
// catalog calls its state Reconnect (#623 review)
it("a server whose Tool was connected with a token says Replace token and opens the Tool, without a sign-in", async () => {
  const token = { id: TOOL_ID, needsReconnecting: true, authMethod: "api_key" };
  const { api, visited } = renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [] } },
      "/api/library/tools/catalog": { status: 200, body: { items: [entry("linear", "Linear", { tool: token })] } },
      [`/api/library/tools/${TOOL_ID}`]: { status: 200, body: { ...REFUSED, authMethod: "api_key" } },
    },
    "/library/tools",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add tool" }));
  const card = await within(screen.getByRole("dialog", { name: "Add tools" })).findByRole("listitem", {
    name: "Linear",
  });

  expect(within(card).getByText("Replace token")).toBeVisible();
  fireEvent.click(within(card).getByRole("button"));

  expect(await screen.findByRole("button", { name: "Replace token" })).toBeVisible();
  expect(visited).toEqual([]);
  expect(api.requests.some((request) => request.endsWith("/reconnect"))).toBe(false);
});

// fails if: two clicks on Reconnect while the first is on its way start two sign-ins
it("Reconnect in the catalog waits for its sign-in: a second click starts no second one", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const tool = { id: TOOL_ID, needsReconnecting: true, authMethod: "oauth" };
  const { api, visited } = renderApp(
    {
      ...BASE,
      "/api/library/tools": { status: 200, body: { tools: [] } },
      "/api/library/tools/catalog": { status: 200, body: { items: [entry("notion", "Notion", { tool })] } },
      [`POST /api/library/tools/${TOOL_ID}/reconnect`]: [held.promise, START],
    },
    "/library/tools",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add tool" }));
  const card = await within(screen.getByRole("dialog", { name: "Add tools" })).findByRole("listitem", {
    name: "Notion",
  });

  expect(within(card).getByRole("button")).toHaveAttribute("aria-busy", "false");
  fireEvent.click(within(card).getByRole("button"));
  expect(within(card).getByRole("button")).toHaveAttribute("aria-busy", "true");
  expect(within(card).getByRole("button")).toBeDisabled();
  fireEvent.click(within(card).getByRole("button"));
  held.resolve(START);

  await waitFor(() => expect(visited).toEqual([AUTHORIZE]));
  expect(api.requests.filter((request) => request.endsWith("/reconnect"))).toHaveLength(1);
});
