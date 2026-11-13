import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConnectionPage } from "@/components/agora/connection-page.tsx";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
import { applyAppStyles } from "@/testing/styles.ts";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar, USER, WORKSPACE } from "../testing/render-app.tsx";

const NOTION = {
  id: "connection_0199e5c2-7f3a-7b4c-8d5e-6f708192a5c1",
  kind: "notion",
  name: "Notion",
  state: "authorized",
  connectedBy: { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a5d1", name: "Ana Lima" },
  connectedAt: "2026-10-03T12:00:00.000Z",
  account: { id: "notion-workspace-1", name: "Acme HQ", email: "agora-admin@acme.com" },
};
const NOT_STARTED = {
  connectionState: "authorized",
  reconnectReason: null,
  status: "not_started",
  selection: [],
  documents: 0,
  truncated: 0,
  failed: 0,
  skipped: { unsupportedType: 0, tooLarge: 0 },
  startedAt: null,
  finishedAt: null,
  errorCode: null,
  needsReconnectingSince: null,
  delayedCode: null,
  delayedSince: null,
};
const ROOTS = {
  status: 200,
  body: {
    roots: [
      { id: "notion-0199e5c2-7f3a-7b4c-8d5e-6f708192a6c1", kind: "page", title: "Product wiki", selected: false },
      {
        id: "notion-database-0199e5c2-7f3a-7b4c-8d5e-6f708192a6c2",
        kind: "database",
        title: "Meeting notes",
        selected: false,
      },
    ],
    readAt: "2026-10-23T09:00:00.000Z",
    reading: false,
  },
};
const NO_DOCUMENTS = { status: 200, body: { documents: [], nextCursor: null } };
const NO_FILES = { status: 200, body: { files: [], connectedBy: null, connectedAt: null } };

// fails if: the list or the page of a Connection shows its logo at another size than Add tools' 24 px (#889)
it.each(["/library/connections", `/library/connections/${NOTION.id}`])(
  "a Connection's logo measures the 24 px of Add tools at %s",
  async (path) => {
    applyAppStyles();
    renderApp(
      {
        "/api/me": SIGNED_IN,
        "/api/workspaces/current": { status: 200, body: { workspace: WORKSPACE } },
        "/api/rooms": NO_ROOMS,
        "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
        "/api/library/files": NO_FILES,
        [`/api/library/connections/${NOTION.id}`]: { status: 200, body: { connection: NOTION } },
        [`/api/library/connections/${NOTION.id}/sync`]: { status: 200, body: NOT_STARTED },
        [`/api/library/connections/${NOTION.id}/documents`]: NO_DOCUMENTS,
      },
      path,
    );

    await waitFor(() => expect(document.querySelector('[data-provider="notion"] img')).not.toBeNull());
    const mark = document.querySelector('[data-provider="notion"]');
    if (!mark) throw new Error("No mark");
    expect(getComputedStyle(mark).width).toBe("calc(var(--spacing) * 6)");
  },
);

// fails if: the Connection list or page omits another year from its connection or refusal date
it.each(["/library/connections", `/library/connections/${NOTION.id}`])(
  "a Connection from another year includes its year at %s",
  async (path) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
    renderApp(
      {
        "/api/me": SIGNED_IN,
        "/api/rooms": NO_ROOMS,
        "/api/library/connections": {
          status: 200,
          body: { connections: [{ ...NOTION, connectedAt: new Date(2025, 9, 3, 10).toISOString() }] },
        },
        [`/api/library/connections/${NOTION.id}/sync`]: {
          status: 200,
          body: {
            ...NOT_STARTED,
            connectionState: "needs_reconnecting",
            reconnectReason: "provider_unauthorized",
            needsReconnectingSince: new Date(2025, 9, 16, 10).toISOString(),
          },
        },
        [`/api/library/connections/${NOTION.id}/roots`]: ROOTS,
        "/api/library/files": NO_FILES,
      },
      path,
    );

    expect(await screen.findByText("Connected by Ana Lima on Oct 3, 2025 · agora-admin@acme.com")).toBeVisible();
    if (path === "/library/connections") {
      expect(await screen.findByText("Since Oct 16, 2025 · nothing new syncs")).toBeVisible();
    } else {
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Notion stopped accepting the access of agora-admin@acme.com on Oct 16, 2025.",
      );
    }
  },
);

afterEach(() => {
  vi.useRealTimers();
});

// fails if: the return from the provider does not land on the new Connection, with who connected it and when. The
// design keeps the row Connecting while what it syncs is chosen; closed without choosing, it is the Connection.
it("the return from OAuth shows the Connection with Connected by", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: { status: 200, body: NOT_STARTED },
      [`/api/library/connections/${NOTION.id}/roots`]: ROOTS,
      "/api/library/files": NO_FILES,
    },
    `/library/connections?connected=${NOTION.id}`,
  );

  const dialog = await screen.findByRole("dialog", { name: "Choose what to sync from Notion" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

  const row = await screen.findByRole("listitem", { name: "Notion" });
  expect(await within(row).findByText("Connected by Ana Lima on Oct 3 · agora-admin@acme.com")).toBeVisible();
});

// fails if: a slow Connectors file listing blocks the OAuth return without Try again or needs a page reload to recover
it("a timed out file listing on the OAuth return can be retried before choosing Notion roots", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const delayed = Promise.withResolvers<Reply>();
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      "/api/library/files": [delayed.promise, NO_FILES],
      [`/api/library/connections/${NOTION.id}/sync`]: { status: 200, body: NOT_STARTED },
      [`/api/library/connections/${NOTION.id}/roots`]: ROOTS,
    },
    `/library/connections?connected=${NOTION.id}`,
  );
  await waitFor(() => expect(api.requests).toContain("GET /api/library/files"));
  await act(() => vi.advanceTimersByTimeAsync(15_000));

  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Try again" })).not.toBeNull();
  expect(api.requests.filter((request) => request.endsWith("/roots"))).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => {
    expect(api.requests.filter((request) => request === "GET /api/library/files")).toHaveLength(2);
    expect(api.requests.filter((request) => request === "GET /api/library/connections")).toHaveLength(2);
  });
  const dialog = await screen.findByRole("dialog", { name: "Choose what to sync from Notion" });
  expect(within(dialog).getByRole("checkbox", { name: "Product wiki" })).toBeVisible();
  expect(screen.queryByText("Agora couldn't connect. Check your connection and try again.")).toBeNull();
  delayed.resolve(NO_FILES);
});

const NO_CONNECTIONS = { status: 200, body: { connections: [] } };
const NOT_FOUND = { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } };

/** #738: the catalog Add Connection opens, once the Connections are read; the one open already, after Back. */
async function openCatalog() {
  const open = screen.queryByRole("dialog", { name: "Add connections" });
  if (open) return open;
  const add = await screen.findByRole("button", { name: "Add Connection" });
  await waitFor(() => expect(add).toBeEnabled());
  fireEvent.click(add);
  return screen.getByRole("dialog", { name: "Add connections" });
}

/** The card of `name` in the catalog. */
const card = (catalog: HTMLElement, name: string) =>
  within(within(catalog).getByRole("listitem", { name })).getByRole("button");

/** Opens the dialog to connect `provider` from Add Connection's catalog (#426, #738). */
async function addConnection(provider: "Notion" | "Google Drive") {
  fireEvent.click(card(await openCatalog(), provider));
}

// fails if: Connect does not ask the API where to authorize, or the browser does not go there
it("Connect Notion warns to use a dedicated account and leads the browser to the provider", async () => {
  const authorizationUrl = "https://oauth.fake.test/notion/authorize?state=s1";
  const { api, visited } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": NO_CONNECTIONS,
      "/api/library/files": NO_FILES,
      "POST /api/library/connections/start": { status: 200, body: { authorizationUrl } },
    },
    "/library/connections",
  );

  await addConnection("Notion");
  const dialog = await screen.findByRole("dialog", { name: "Connect Notion" });
  expect(within(dialog).getByRole("note")).toHaveTextContent(
    "Use a shared account, like an admin mailbox, not your own.",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Continue to Notion" }));

  await screen.findByText("Opening Notion…");
  expect(api.bodies).toEqual([{ provider: "notion" }]);
  expect(visited).toEqual([authorizationUrl]);
});

/** Goes to authorize `provider` from the list, and leaves the page as the browser does. */
async function leaveToAuthorize(provider: "Notion" | "Google Drive") {
  const { visited } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": NO_CONNECTIONS,
      "/api/library/files": NO_FILES,
      "POST /api/library/connections/start": {
        status: 200,
        body: { authorizationUrl: "https://oauth.fake.test/authorize?state=s1" },
      },
    },
    "/library/connections",
  );
  await addConnection(provider);
  fireEvent.click(
    await screen.findByRole("button", { name: `Continue to ${provider === "Notion" ? "Notion" : "Google"}` }),
  );
  await screen.findByText(/^Opening /);
  expect(visited).toHaveLength(1);
  cleanup();
}

// fails if: a refused or expired authorization shows nothing, or reads as connected
it.each([
  {
    code: "oauth_denied",
    text: "Notion didn't give Agora access, so nothing was connected. Connect again and choose Allow access.",
  },
  {
    code: "oauth_state_invalid",
    text: "The connection to Notion expired before it finished, so nothing was connected. Connect again to start over.",
  },
])("the return with $code says why nothing was connected, and Notion stays to connect", async ({ code, text }) => {
  await leaveToAuthorize("Notion");

  window.history.replaceState(null, "", `/library/connections?error=${code}`);
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": NO_CONNECTIONS,
      "/api/library/files": NO_FILES,
    },
    `/library/connections?error=${code}`,
  );

  expect(await screen.findByRole("alert")).toHaveTextContent(text);
  expect(within(card(await openCatalog(), "Notion")).queryByText(/Connected|Reconnect/)).toBeNull();
  expect(`${window.location.pathname}${window.location.search}`).toBe("/library/connections");
});

const SYNCING = { ...NOT_STARTED, status: "syncing", startedAt: "2026-10-22T12:40:00.000Z" };
type Reply = { status: number; body: unknown };

// fails if: the return does not lead to choosing what to sync, or the choice does not reach the API
it("back from Notion, the row is Connecting until the roots come, and Start syncing sends what was chosen", async () => {
  let roots: (reply: Reply) => void = () => undefined;
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: { status: 200, body: NOT_STARTED },
      [`/api/library/connections/${NOTION.id}/roots`]: new Promise<Reply>((resolve) => {
        roots = resolve;
      }),
      "/api/library/files": NO_FILES,
      [`PUT /api/library/connections/${NOTION.id}/selection`]: { status: 202, body: SYNCING },
    },
    `/library/connections?connected=${NOTION.id}`,
  );

  const row = await screen.findByRole("listitem", { name: "Notion" });
  expect(await within(row).findByText("Back from Notion. Finishing the connection…")).toBeVisible();
  expect(within(row).getByText("Connecting")).toBeVisible();
  roots(ROOTS);

  const dialog = await screen.findByRole("dialog", { name: "Choose what to sync from Notion" });
  fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search pages and databases" }), {
    target: { value: "meet" },
  });
  expect(within(dialog).queryByRole("checkbox", { name: "Product wiki" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Meeting notes" }));
  fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search pages and databases" }), {
    target: { value: "" },
  });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Product wiki" }));
  expect(within(dialog).getByText(/^2 selected: 1 page and 1 database\./)).toHaveTextContent(
    "2 selected: 1 page and 1 database. Only what agora-admin@acme.com can see in Notion shows here; share more with it in Notion to add it.",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Start syncing" }));
  const end = await screen.findByRole("dialog", { name: "Syncing from Notion" });
  fireEvent.click(within(end).getByRole("button", { name: "Not now" }));

  await waitFor(() => expect(window.location.pathname).toBe(`/library/connections/${NOTION.id}`));
  expect(api.bodies).toEqual([
    {
      rootIds: ["notion-database-0199e5c2-7f3a-7b4c-8d5e-6f708192a6c2", "notion-0199e5c2-7f3a-7b4c-8d5e-6f708192a6c1"],
    },
  ]);
});

// #739: the end of the choice leads to a Collection of what was chosen.
const CHOSEN = {
  status: 200,
  body: { ...ROOTS.body, roots: ROOTS.body.roots.map((root) => ({ ...root, selected: true })) },
};
const NOTION_SOURCE = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a1";

// fails if: after Start syncing nothing leads to a Collection, or New collection opens without what was chosen
it("after Start syncing, Create a Collection from it opens New collection with what was chosen picked", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: { status: 200, body: NOT_STARTED },
      [`/api/library/connections/${NOTION.id}/roots`]: [ROOTS, CHOSEN],
      "/api/library/files": NO_FILES,
      [`PUT /api/library/connections/${NOTION.id}/selection`]: { status: 202, body: SYNCING },
      "/api/library/data-sources": {
        status: 200,
        body: { dataSources: [{ id: NOTION_SOURCE, name: "Notion", kind: "notion" }] },
      },
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
    },
    `/library/connections?connected=${NOTION.id}`,
  );

  const dialog = await screen.findByRole("dialog", { name: "Choose what to sync from Notion" });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Product wiki" }));
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Meeting notes" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Start syncing" }));

  const end = await screen.findByRole("dialog", { name: "Syncing from Notion" });
  expect(end).toHaveTextContent("Agora is syncing what you chose. Agents search it once it is in a Collection.");
  fireEvent.click(within(end).getByRole("button", { name: "Create a Collection from it" }));

  await waitFor(() => expect(window.location.pathname).toBe(`/library/collections/new/from/${NOTION.id}`));
  expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Notion · Product wiki and Meeting notes");
  expect(
    within(screen.getByRole("list", { name: "Selected" }))
      .getAllByRole("listitem")
      .map((item) => item.getAttribute("aria-label")),
  ).toEqual(["Product wiki", "Meeting notes"]);
});

// fails if: the first opening shows an empty choice, as if Notion shared nothing, while the first read of the roots
// is under way (#318), or never asks again
it("the first opening waits for the first read of the roots to end, and opens with them", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const unread = { status: 200, body: { roots: [], readAt: null, reading: true } };
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: { status: 200, body: NOT_STARTED },
      [`/api/library/connections/${NOTION.id}/roots`]: [unread, unread, ROOTS],
      "/api/library/files": NO_FILES,
    },
    `/library/connections?connected=${NOTION.id}`,
  );

  const row = await screen.findByRole("listitem", { name: "Notion" });
  expect(within(row).getByText("Connecting")).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1_000));

  const dialog = await screen.findByRole("dialog", { name: "Choose what to sync from Notion" });
  expect(within(dialog).getByRole("checkbox", { name: "Product wiki" })).toBeVisible();
  expect(within(dialog).queryByText(/shares nothing/)).toBeNull();
});

const DRIVE = {
  ...NOTION,
  id: "connection_0199e5c2-7f3a-7b4c-8d5e-6f708192a5c2",
  kind: "google_drive",
  name: "Google Drive",
  connectedBy: { id: NOTION.connectedBy.id, name: "Carla Dias" },
  connectedAt: "2026-10-14T12:00:00.000Z",
  account: { id: "drive-permission-1", name: "Agora admin", email: "agora-admin@acme.com" },
};

// fails if: the Drive's choice does not say that only folders can be roots (founder's decision, #257)
it("choosing what to sync from Google Drive lists folders and shared drives and says loose files are not synced", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [DRIVE] } },
      [`/api/library/connections/${DRIVE.id}/sync`]: { status: 200, body: NOT_STARTED },
      [`/api/library/connections/${DRIVE.id}/roots`]: {
        status: 200,
        body: {
          roots: [
            { id: "gdrive-board", kind: "folder", title: "Board", selected: false },
            { id: "gdrive-marketing", kind: "shared_drive", title: "Marketing", selected: true },
          ],
          readAt: "2026-10-23T09:00:00.000Z",
          reading: false,
        },
      },
      "/api/library/files": NO_FILES,
    },
    `/library/connections?connected=${DRIVE.id}`,
  );

  const dialog = await screen.findByRole("dialog", { name: "Choose what to sync from Google Drive" });
  expect(within(dialog).getByRole("checkbox", { name: "Marketing" })).toBeChecked();
  expect(within(dialog).getByRole("listitem", { name: "Board" })).toHaveTextContent("Folder");
  expect(within(dialog).getByRole("listitem", { name: "Marketing" })).toHaveTextContent("Shared drive");
  expect(within(dialog).getByText(/^1 selected: 1 shared drive\./)).toHaveTextContent(
    "1 selected: 1 shared drive. Only folders and shared drives can be chosen: files at the top of My Drive aren't synced, so put them in a folder.",
  );
  expect(
    within(screen.getByRole("listitem", { name: "Google Drive", hidden: true })).getByText(
      "Back from Google. Finishing the connection…",
    ),
  ).toBeInTheDocument();
});

const SELECTED_ROOTS = {
  status: 200,
  body: { ...ROOTS.body, roots: ROOTS.body.roots.map((root) => ({ ...root, selected: true })) },
};
const syncOf = (overrides: Record<string, unknown>) => ({
  status: 200,
  body: { ...NOT_STARTED, selection: SELECTED_ROOTS.body.roots.map((root) => root.id), ...overrides },
});

// fails if: the last sync loses another year while passing through the relative-time formatter
it.each([
  ["/library/connections", "1,284 documents · Oct 16, 2025 at 10:00 AM"],
  [`/library/connections/${NOTION.id}`, "Last synced Oct 16, 2025 at 10:00 AM."],
])("a sync from another year includes its year at %s", async (path, expected) => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: syncOf({
        status: "synced",
        documents: 1284,
        finishedAt: new Date(2025, 9, 16, 10).toISOString(),
      }),
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
      "/api/library/files": NO_FILES,
    },
    path,
  );

  expect(await screen.findByText(expected)).toBeVisible();
});

const HANDBOOK_ID = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a7c1";
const notionPage = (routes: Parameters<typeof renderApp>[0]) =>
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: syncOf({}),
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
      "/api/library/files": NO_FILES,
      ...routes,
    },
    `/library/connections/${NOTION.id}`,
  );
const openUsedBy = async (name: string) => {
  fireEvent.mouseDown(await screen.findByRole("tab", { name }));
  fireEvent.click(screen.getByRole("tab", { name }));
};

// fails if: a Connection's Used by does not name the Collections that hold it, counts wrong, or a Collection does not
// open its page (#429)
it("a Connection's Used by names the Collections that hold it, and opens a Collection's page", async () => {
  notionPage({
    [`/api/library/connections/${NOTION.id}/collections`]: {
      status: 200,
      body: {
        collections: [
          { id: HANDBOOK_ID, name: "Handbook" },
          { id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a7c2", name: "Product docs" },
        ],
      },
    },
    [`/api/collections/${HANDBOOK_ID}`]: Promise.withResolvers<never>().promise,
  });
  expect(await screen.findByRole("tab", { name: "Info" })).toHaveAttribute("aria-selected", "true");

  await openUsedBy("Used by · 2");
  const list = screen.getByRole("list", { name: "Collections with this connection" });
  expect(
    within(list)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Handbook", "Product docs"]);
  const handbook = within(list).getByRole("link", { name: "Handbook" });
  expect(handbook).toHaveAttribute("href", `/library/collections/${HANDBOOK_ID}`);
  expect(fireEvent.click(handbook)).toBe(false);
  await waitFor(() => expect(window.location.pathname).toBe(`/library/collections/${HANDBOOK_ID}`));
});

// fails if: a Connection no Collection holds shows an empty Used by, or a failed reading of it cannot be retried
it("a Connection no Collection holds says so in Used by, and a failed reading of it can be tried again", async () => {
  notionPage({
    [`/api/library/connections/${NOTION.id}/collections`]: [
      { status: 503, body: { type: "about:blank", title: "No", status: 503, code: "service_unavailable" } },
      { status: 200, body: { collections: [] } },
    ],
  });
  await screen.findByRole("heading", { level: 1, name: "Notion" });

  await openUsedBy("Used by");
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.queryByText("Not used yet")).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByRole("tab", { name: "Used by · 0" })).toBeVisible();
  expect(screen.getByText("Not used yet")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.queryByRole("list", { name: "Collections with this connection" })).toBeNull();
});

// fails if: a session that ended while Used by was read does not sign the person out
it("a Connection's Used by read without a session signs the person out", async () => {
  notionPage({
    [`/api/library/connections/${NOTION.id}/collections`]: {
      status: 401,
      body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
    },
  });
  expect(await screen.findByRole("heading", { name: "Welcome to Agora" })).toBeVisible();
});

// fails if: the sync's place shows no skeleton while it is read, keeps it once read, or a reading that fails after one
// was shown says the state could not be read instead of keeping the one shown (#429: these moved into Info)
it("Info shows a skeleton until the sync is read, and keeps the state shown when a later reading fails", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-10-22T12:45:00.000Z"));
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = notionPage({
    [`/api/library/connections/${NOTION.id}/sync`]: [
      held.promise,
      { status: 503, body: { type: "about:blank", title: "No", status: 503, code: "service_unavailable" } },
    ],
    [`/api/library/connections/${NOTION.id}/documents?list=cut&limit=3`]: NO_DOCUMENTS,
    [`/api/library/connections/${NOTION.id}/documents?list=skipped&limit=3`]: NO_DOCUMENTS,
    [`/api/library/connections/${NOTION.id}/collections`]: { status: 200, body: { collections: [] } },
  });
  const info = await screen.findByRole("tabpanel", { name: "Info" });
  expect(info.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(1);

  held.resolve(syncOf({ status: "syncing", documents: 812 }));
  const summary = await screen.findByRole("region", { name: "Sync" });
  expect(info.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(5_000);
  await waitFor(() => expect(api.requests.filter((request) => request.endsWith(`${NOTION.id}/sync`))).toHaveLength(2));
  await vi.advanceTimersByTimeAsync(0);

  expect(within(summary).getByText("Syncing")).toBeVisible();
  expect(screen.queryByText("Couldn't read how the sync stands. Agora tries again in a few seconds.")).toBeNull();
});

// fails if: a sync that could not be read keeps its skeleton beside the error, or a Connection with nothing chosen
// leaves an empty line where what it syncs goes
it("Info shows only the error when the sync cannot be read, and nothing for a Connection with nothing chosen", async () => {
  notionPage({
    [`/api/library/connections/${NOTION.id}/sync`]: [
      { status: 503, body: { type: "about:blank", title: "No", status: 503, code: "service_unavailable" } },
    ],
    [`/api/library/connections/${NOTION.id}/collections`]: { status: 200, body: { collections: [] } },
  });
  const info = await screen.findByRole("tabpanel", { name: "Info" });
  expect(await within(info).findByRole("alert")).toHaveTextContent(
    "Couldn't read how the sync stands. Agora tries again in a few seconds.",
  );
  expect(info.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0);
});

it("Info of a Connection with nothing chosen says nothing of what it syncs", async () => {
  notionPage({
    [`/api/library/connections/${NOTION.id}/sync`]: { status: 200, body: NOT_STARTED },
    [`/api/library/connections/${NOTION.id}/documents?list=cut&limit=3`]: NO_DOCUMENTS,
    [`/api/library/connections/${NOTION.id}/documents?list=skipped&limit=3`]: NO_DOCUMENTS,
    [`/api/library/connections/${NOTION.id}/collections`]: { status: 200, body: { collections: [] } },
  });
  const info = await screen.findByRole("tabpanel", { name: "Info" });
  await within(info).findByRole("region", { name: "Sync" });
  expect(info.querySelector("p:empty")).toBeNull();
});

// fails if: the page, given another Connection without being remounted, keeps reading the Used by of the first
it("given another Connection, the page reads its Used by", async () => {
  const other = "connection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f9";
  const api = fakeApiFetch({
    "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
  });
  const props = {
    client: createApiClient({ fetch: api.fetch }),
    failureText: () => "Couldn't load this.",
    onSignedOut: () => undefined,
    onBack: () => undefined,
    navigate: () => undefined,
    providerReturn: null,
    onOpenCollection: () => undefined,
    onCreateCollection: () => undefined,
  };
  const view = render(<ConnectionPage {...props} connectionId={NOTION.id} />);
  await waitFor(() => expect(api.requests).toContain(`GET /api/library/connections/${NOTION.id}/collections`));

  view.rerender(<ConnectionPage {...props} connectionId={other} />);
  await waitFor(() => expect(api.requests).toContain(`GET /api/library/connections/${other}/collections`));
});

// fails if: leaving a Connection's page leaves the reading of its Used by alive
it("leaving a Connection's page cancels the reading of its Used by", async () => {
  const { api } = notionPage({
    [`/api/library/connections/${NOTION.id}/collections`]: Promise.withResolvers<never>().promise,
  });
  await screen.findByRole("heading", { level: 1, name: "Notion" });
  const index = api.requests.indexOf(`GET /api/library/connections/${NOTION.id}/collections`);
  expect(index).toBeGreaterThan(-1);

  cleanup();
  expect(api.signals[index]?.aborted).toBe(true);
});

// fails if: the page of a Connection does not show its counts, or stops reading the state while it syncs
it("the page of a syncing Connection shows the counts and follows them until it is synced", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-10-22T12:45:00.000Z"));
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: [
        syncOf({ status: "syncing", documents: 812, truncated: 1, skipped: { unsupportedType: 3, tooLarge: 1 } }),
        syncOf({
          status: "synced",
          documents: 1284,
          truncated: 3,
          skipped: { unsupportedType: 10, tooLarge: 2 },
          finishedAt: "2026-10-22T12:40:00.000Z",
        }),
      ],
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
      [`/api/library/connections/${NOTION.id}/documents?list=cut&limit=3`]: NO_DOCUMENTS,
      [`/api/library/connections/${NOTION.id}/documents?list=skipped&limit=3`]: NO_DOCUMENTS,
    },
    `/library/connections/${NOTION.id}`,
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Notion" })).toBeVisible();
  expect(screen.getByText("Connected by Ana Lima on Oct 3 · agora-admin@acme.com")).toBeVisible();
  const summary = await screen.findByRole("region", { name: "Sync" });
  expect(within(summary).getByText("Syncing")).toBeVisible();
  expect(within(summary).getByText("The counts grow as documents are read.", { exact: false })).toBeVisible();
  expect(within(summary).getByRole("list").textContent).toBe(
    "812documents synced1cut at the text limit4skipped for their type or size",
  );
  expect(
    await screen.findByText("Syncs 1 page and 1 database with everything under them: Product wiki and Meeting notes."),
  ).toBeVisible();

  await vi.advanceTimersByTimeAsync(5_000);
  expect(await within(summary).findByText("Synced")).toBeVisible();
  expect(within(summary).getByText("Last synced 5 min ago.")).toBeVisible();
  expect(within(summary).getByRole("list").textContent).toBe(
    "1,284documents synced3cut at the text limit12skipped for their type or size",
  );
});

const NEEDS_RECONNECTING = syncOf({
  connectionState: "needs_reconnecting",
  reconnectReason: "provider_unauthorized",
  needsReconnectingSince: "2026-10-16T14:02:00.000Z",
  status: "synced",
  documents: 1284,
  finishedAt: "2026-10-16T14:02:00.000Z",
});

// fails if: a Connection that needs reconnecting does not say since when (#298) nor offer Reconnect on its page, or a refused
// reconnection does not name the account it refused (#298)
it("a Connection that needs reconnecting offers Reconnect, and a Notion account of another workspace is refused on its page", async () => {
  const authorizationUrl = "https://oauth.fake.test/notion/authorize?state=s2";
  const { api, visited } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: NEEDS_RECONNECTING,
      "/api/library/files": NO_FILES,
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
      [`POST /api/library/connections/${NOTION.id}/reconnect`]: { status: 200, body: { authorizationUrl } },
    },
    "/library/connections",
  );

  const row = await screen.findByRole("listitem", { name: "Notion" });
  expect(await within(row).findByText("Needs reconnecting")).toBeVisible();
  expect(within(row).getByText("Since Oct 16 · nothing new syncs")).toBeVisible();
  fireEvent.click(within(row).getByRole("button", { name: "Notion" }));
  fireEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
  const dialog = await screen.findByRole("dialog", { name: "Reconnect Notion" });
  expect(dialog).toHaveTextContent("Sign in with an account of Acme HQ, the Notion workspace this Connection syncs.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Continue to Notion" }));
  await screen.findByText("Opening Notion…");
  expect(api.requests).toContain(`POST /api/library/connections/${NOTION.id}/reconnect`);
  expect(visited).toEqual([authorizationUrl]);
  cleanup();

  const refused = "error=reconnect_other_workspace&refused_name=Globex&refused_email=agora-admin%40globex.com";
  window.history.replaceState(null, "", `/library/connections?${refused}`);
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: NEEDS_RECONNECTING,
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
    },
    `/library/connections?${refused}`,
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Notion" })).toBeVisible();
  expect(window.location.pathname).toBe(`/library/connections/${NOTION.id}`);
  const notices = await screen.findAllByRole("alert");
  // As the design's Reconnect refused: the refusal in place of the notice of needing to reconnect, not under it.
  expect(notices.map((notice) => notice.textContent)).toEqual([
    "agora-admin@globex.com is in the Notion workspace Globex, not Acme HQ, so the Connection wasn't changed. Reconnect with an account of Acme HQ.",
  ]);
  expect(screen.getByRole("button", { name: "Reconnect" })).toBeVisible();
});

// fails if: a screen reader hears only the provider of a Connection that needs reconnecting, not its state (#637)
it("a screen reader hears a Connection's row by its name, described by who connected it and that it needs reconnecting", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: NEEDS_RECONNECTING,
      "/api/library/files": NO_FILES,
    },
    "/library/connections",
  );

  const row = await screen.findByRole("listitem", { name: "Notion" });
  await within(row).findByText("Needs reconnecting");
  const open = within(row).getAllByRole("button")[0];
  expect(open).toHaveAccessibleName("Notion");
  expect(open).toHaveAccessibleDescription(
    "Connected by Ana Lima on Oct 3 · agora-admin@acme.com Needs reconnecting Since Oct 16 · nothing new syncs",
  );
  const files = within(screen.getByRole("listitem", { name: "Files" })).getAllByRole("button")[0];
  expect(files).toHaveAccessibleName("Files");
  expect(files).toHaveAccessibleDescription(
    "Workspace uploads · PDF, DOCX, PPTX, TXT, MD, CSV · 50 MB per file Workspace Connection",
  );
});

const SERVER_ERROR = {
  status: 500,
  body: { type: "about:blank", title: "Internal error", status: 500, code: "internal" },
};

// fails if: a reading of the state that failed is never made again, or a failed sync does not say so
it("after a failed reading the page reads the state again, and a failed sync says Agora tries again on its own", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: [
        SERVER_ERROR,
        syncOf({
          status: "error",
          errorCode: "source_unavailable",
          documents: 1284,
          finishedAt: "2026-10-21T21:10:00.000Z",
        }),
      ],
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
    },
    `/library/connections/${NOTION.id}`,
  );

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't read how the sync stands. Agora tries again in a few seconds.",
  );
  await vi.advanceTimersByTimeAsync(5_000);

  const summary = await screen.findByRole("region", { name: "Sync" });
  expect(within(summary).getByText("Sync error")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The last sync failed: Notion didn't answer in time. Agora tries again on its own, and what was synced stays searchable.",
  );
  expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
});

const AS_MEMBER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };

// fails if: Library shows Connections to a member, or an Owner does not reach it from Library
it("an Owner finds Connections in Library", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": NO_CONNECTIONS,
      "/api/library/files": NO_FILES,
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
  ).toEqual(["Agents", "Routines", "Skills", "Tools", "Collections", "Connections"]);
  const knowledge = within(sidebar()).getByRole("list", { name: "Knowledge" });
  expect(
    within(knowledge)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Collections", "Connections"]);
  fireEvent.click(within(knowledge).getByRole("link", { name: "Connections" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Connections" })).toBeVisible();
  expect(window.location.pathname).toBe("/library/connections");
});

// fails if: the address of a Connection the workspace does not have shows anything but Page not found, or its
// sentence and button name different places (#429, audit finding 12)
it.each([
  ["missing from the list", NO_CONNECTIONS, { status: 200, body: NOT_STARTED }],
  // Listed, but removed by the time its sync is read.
  ["whose sync is not found", { status: 200, body: { connections: [NOTION] } }, NOT_FOUND],
])("the address of a Connection %s reads Page not found, and Go to Connections leads back", async (_, listed, sync) => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": listed,
      [`/api/library/connections/${NOTION.id}/sync`]: sync,
      "/api/library/files": NO_FILES,
    },
    `/library/connections/${NOTION.id}`,
  );

  expect(await screen.findByText("Check the address, or go back to Connections.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Go to Connections" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Connections" })).toBeVisible();
});

// fails if: a member sees Connect or the upload, or learns that a Connection exists
it.each(["/library/connections", "/library/connections/files", `/library/connections/${NOTION.id}`])(
  "a member at %s reads Page not found, with no Connect and no upload",
  async (path) => {
    const { api } = renderApp({ "/api/me": AS_MEMBER, "/api/rooms": NO_ROOMS }, path);

    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Upload files" })).toBeNull();
    expect(screen.queryByLabelText("Choose files to upload")).toBeNull();
    expect(within(sidebar()).queryByRole("link", { name: "Connections" })).toBeNull();
    expect(api.requests.filter((request) => request.includes("/library/"))).toEqual([]);
  },
);

// fails if: Edit selection keeps what was undone in a closed dialog, or the saved selection does not show
it("Edit selection opens with what syncs, forgets what was undone when closed, and saving starts the sync", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: syncOf({
        status: "synced",
        documents: 40,
        finishedAt: "2026-10-22T09:00:00.000Z",
      }),
      [`/api/library/connections/${NOTION.id}/roots`]: [
        SELECTED_ROOTS,
        SELECTED_ROOTS,
        SELECTED_ROOTS,
        {
          status: 200,
          body: {
            ...SELECTED_ROOTS.body,
            roots: [{ ...SELECTED_ROOTS.body.roots[0] }, { ...SELECTED_ROOTS.body.roots[1], selected: false }],
          },
        },
      ],
      [`PUT /api/library/connections/${NOTION.id}/selection`]: {
        ...syncOf({
          status: "syncing",
          selection: [SELECTED_ROOTS.body.roots[0]?.id],
          startedAt: "2026-10-22T09:30:00.000Z",
        }),
        status: 202,
      },
    },
    `/library/connections/${NOTION.id}`,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Edit selection" }));
  let dialog = await screen.findByRole("dialog", { name: "Choose what to sync from Notion" });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Meeting notes" }));
  expect(within(dialog).getByRole("checkbox", { name: "Meeting notes" })).not.toBeChecked();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

  fireEvent.click(screen.getByRole("button", { name: "Edit selection" }));
  dialog = await screen.findByRole("dialog", { name: "Choose what to sync from Notion" });
  expect(within(dialog).getByRole("checkbox", { name: "Meeting notes" })).toBeChecked();
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Meeting notes" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Start syncing" }));
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Syncing from Notion" })).getByRole("button", { name: "Not now" }),
  );

  const summary = await screen.findByRole("region", { name: "Sync" });
  expect(await within(summary).findByText("Syncing")).toBeVisible();
  expect(await screen.findByText("Syncs 1 page with everything under them: Product wiki.")).toBeVisible();
  expect(api.bodies).toEqual([{ rootIds: [SELECTED_ROOTS.body.roots[0]?.id] }]);
});

// fails if: the error of a failed Connect is still there when the dialog opens again
it("a Connect the API refused says why, and the dialog opens again without the old error", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": NO_CONNECTIONS,
      "/api/library/files": NO_FILES,
      "POST /api/library/connections/start": {
        status: 503,
        body: {
          type: "about:blank",
          title: "The connection could not be started",
          status: 503,
          code: "provider_unavailable",
        },
      },
    },
    "/library/connections",
  );

  const connect = async () => {
    await addConnection("Google Drive");
    return screen.findByRole("dialog", { name: "Connect Google Drive" });
  };
  let dialog = await connect();
  fireEvent.click(within(dialog).getByRole("button", { name: "Continue to Google" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Google Drive couldn't be reached. Try again in a few minutes.",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Back" }));

  dialog = await connect();
  expect(within(dialog).queryByRole("alert")).toBeNull();
  expect(within(dialog).getByRole("button", { name: "Continue to Google" })).toBeEnabled();
});

/** A reply the test holds until it answers it. */
function held() {
  let answer: (reply: Reply) => void = () => undefined;
  const promise = new Promise<Reply>((resolve) => {
    answer = resolve;
  });
  return { promise, answer: (reply: Reply) => answer(reply) };
}

// fails if: an Owner cannot take out the last root a Connection syncs, or nothing says that saving stops the sync
it("taking out every root says the sync stops, and Stop syncing saves an empty selection", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: syncOf({ status: "synced", documents: 40 }),
      [`/api/library/connections/${NOTION.id}/roots`]: [SELECTED_ROOTS, SELECTED_ROOTS, ROOTS],
      [`PUT /api/library/connections/${NOTION.id}/selection`]: { status: 202, body: NOT_STARTED },
    },
    `/library/connections/${NOTION.id}`,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Edit selection" }));
  const dialog = await screen.findByRole("dialog", { name: "Choose what to sync from Notion" });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Product wiki" }));
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Meeting notes" }));
  expect(within(dialog).getByText(/^Nothing selected/)).toHaveTextContent(
    "Nothing selected. Saving stops the sync, and agents no longer find what was synced from Notion.",
  );
  expect(within(dialog).queryByRole("button", { name: "Start syncing" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Stop syncing" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.bodies).toEqual([{ rootIds: [] }]);
  expect(
    within(screen.getByRole("region", { name: "Sync" })).getByText("Nothing syncs yet: choose what to sync."),
  ).toBeVisible();
});

// fails if: a reading slower than the polling interval is thrown away by the next one, or a second reading is asked meanwhile
it("a slow reading of the sync is shown when it answers, and the next is asked five seconds after it", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const slow = held();
  const path = `/api/library/connections/${NOTION.id}/sync`;
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [path]: [
        syncOf({ status: "syncing", documents: 812 }),
        slow.promise,
        syncOf({ status: "synced", documents: 1284, finishedAt: "2026-10-22T12:40:00.000Z" }),
      ],
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
    },
    `/library/connections/${NOTION.id}`,
  );

  const summary = await screen.findByRole("region", { name: "Sync" });
  expect(within(summary).getByText("812")).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(6_000);
  });
  expect(api.requests.filter((request) => request === `GET ${path}`)).toHaveLength(2);

  await act(async () => {
    slow.answer(syncOf({ status: "syncing", documents: 900 }));
  });
  expect(within(summary).getByText("900")).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4_000);
  });
  expect(api.requests.filter((request) => request === `GET ${path}`)).toHaveLength(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(await within(summary).findByText("Synced")).toBeVisible();
  expect(api.requests.filter((request) => request === `GET ${path}`)).toHaveLength(3);
});

// fails if: the Connection's name, Edit selection and Reconnect never come back after a reading of it that failed
it("after a failed reading of the Connection the page reads it again and offers Reconnect", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": [SERVER_ERROR, { status: 200, body: { connections: [NOTION] } }],
      [`/api/library/connections/${NOTION.id}/sync`]: [SERVER_ERROR, NEEDS_RECONNECTING],
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
    },
    `/library/connections/${NOTION.id}`,
  );

  await screen.findByText("Couldn't read how the sync stands. Agora tries again in a few seconds.");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });

  expect(await screen.findByRole("heading", { level: 1, name: "Notion" })).toBeVisible();
  expect(within(screen.getByRole("region", { name: "Sync" })).getByText("Needs reconnecting")).toBeVisible();
  expect(screen.getByRole("button", { name: "Reconnect" })).toBeVisible();
  // #298: since when, as the design's Notion · Needs reconnecting.
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Notion stopped accepting the access of agora-admin@acme.com on Oct 16. What was synced stays searchable, but nothing new syncs until an Owner reconnects.",
  );
});

// fails if: a reading of the sync asked before the selection was saved, answered after, puts back the state before it
it("a reading of the sync asked before saving the selection does not undo what saving answered", async () => {
  const old = held();
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: old.promise,
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
      [`PUT /api/library/connections/${NOTION.id}/selection`]: {
        ...syncOf({ status: "syncing", documents: 10, startedAt: "2026-10-22T09:30:00.000Z" }),
        status: 202,
      },
    },
    `/library/connections/${NOTION.id}`,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Edit selection" }));
  const dialog = await screen.findByRole("dialog", { name: "Choose what to sync from Notion" });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Meeting notes" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Start syncing" }));
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Syncing from Notion" })).getByRole("button", { name: "Not now" }),
  );
  const summary = await screen.findByRole("region", { name: "Sync" });
  expect(within(summary).getByText("Syncing")).toBeVisible();

  await act(async () => {
    old.answer(syncOf({ status: "synced", documents: 40, finishedAt: "2026-10-22T09:00:00.000Z" }));
  });
  expect(within(summary).getByText("Syncing")).toBeVisible();
  expect(within(summary).getByText("10")).toBeVisible();
});

const documentsPath = (list: string, query = "limit=3") =>
  `/api/library/connections/${NOTION.id}/documents?list=${list}&${query}`;
const cutPage = (id: string, title: string, parentTitle: string | null) => ({
  id: `notion-0199e5c2-7f3a-7b4c-8d5e-6f708192a8${id}`,
  kind: "page",
  title,
  parentTitle,
  reason: "cut",
});
const AFTER = "0199e5c2-7f3a-7b4c-8d5e-6f708192a9f1";

// fails if: the page of a Connection does not list its documents cut and skipped, with where each sits and why, or
// "Show all" does not page through the rest (#298)
it("the page of a Connection lists the cut and the skipped with why, and Show all reads the rest page by page", async () => {
  const skippedFile = (n: string, name: string, reason: string) => ({
    id: `gdrive-1Skipped${n}`,
    kind: "file",
    title: name,
    parentTitle: "Roadmap",
    reason,
  });
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: syncOf({
        status: "synced",
        documents: 1284,
        truncated: 1,
        skipped: { unsupportedType: 3, tooLarge: 1 },
        finishedAt: "2026-10-22T12:40:00.000Z",
      }),
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
      [documentsPath("cut")]: {
        status: 200,
        body: { documents: [cutPage("01", "All-hands transcripts 2025", "Meeting notes")], nextCursor: null },
      },
      [documentsPath("skipped")]: {
        status: 200,
        body: {
          documents: [
            skippedFile("1", "Office floor plan.png", "unsupported_type"),
            skippedFile("2", "Market study 2026.pdf", "too_large"),
            skippedFile("3", "deploy.py", "unsupported_type"),
          ],
          nextCursor: AFTER,
        },
      },
      [documentsPath("skipped", `after=${AFTER}&limit=50`)]: {
        status: 200,
        body: { documents: [skippedFile("4", "all-hands.m4a", "unsupported_type")], nextCursor: null },
      },
    },
    `/library/connections/${NOTION.id}`,
  );

  const cut = await screen.findByRole("list", { name: "Cut at the text limit" });
  expect(screen.getByRole("heading", { name: "Cut at the text limit · 1" })).toBeVisible();
  expect(
    within(cut)
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual([
    "All-hands transcripts 2025Page in Meeting notesIndexed · cutOver the text limit: only the start of its text is searchable.",
  ]);
  const skipped = await screen.findByRole("list", { name: "Skipped" });
  expect(screen.getByRole("heading", { name: "Skipped · 4" })).toBeVisible();
  expect(
    within(skipped)
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual([
    "Office floor plan.pngFile in RoadmapSkippedImages aren't supported.",
    "Market study 2026.pdfFile in RoadmapSkippedOver 50 MB, the limit for a file.",
    "deploy.pyFile in RoadmapSkippedIts type isn't supported.",
  ]);

  fireEvent.click(screen.getByRole("button", { name: "Show all 4" }));

  await waitFor(() => expect(within(skipped).getAllByRole("listitem")).toHaveLength(4));
  expect(within(skipped).getAllByRole("listitem")[3]).toHaveTextContent("all-hands.m4aFile in RoadmapSkipped");
  expect(screen.queryByRole("button", { name: "Show all 4" })).toBeNull();
  expect(api.requests.filter((request) => request.includes("/documents"))).toEqual([
    `GET ${documentsPath("cut")}`,
    `GET ${documentsPath("skipped")}`,
    `GET ${documentsPath("skipped", `after=${AFTER}&limit=50`)}`,
  ]);
});

// fails if: a page of "Show all" asked before the sync changed the list, answered after, puts back documents the list
// no longer has (#298, review of #353)
it("a page of Show all asked before the list changed does not come back into the new list", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const stale = held();
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: [
        syncOf({ status: "syncing", documents: 812, truncated: 4 }),
        syncOf({ status: "syncing", documents: 900, truncated: 2 }),
      ],
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
      [documentsPath("skipped")]: NO_DOCUMENTS,
      [documentsPath("cut")]: [
        {
          status: 200,
          body: {
            documents: [
              cutPage("01", "Standup 1", "Meeting notes"),
              cutPage("02", "Standup 2", "Meeting notes"),
              cutPage("03", "Standup 3", "Meeting notes"),
            ],
            nextCursor: AFTER,
          },
        },
        {
          status: 200,
          body: {
            documents: [cutPage("01", "Standup 1", "Meeting notes"), cutPage("02", "Standup 2", "Meeting notes")],
            nextCursor: null,
          },
        },
      ],
      [documentsPath("cut", `after=${AFTER}&limit=50`)]: stale.promise,
    },
    `/library/connections/${NOTION.id}`,
  );

  const cut = await screen.findByRole("list", { name: "Cut at the text limit" });
  await waitFor(() => expect(within(cut).getAllByRole("listitem")).toHaveLength(3));
  fireEvent.click(screen.getByRole("button", { name: "Show all 4" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(await screen.findByRole("heading", { name: "Cut at the text limit · 2" })).toBeVisible();
  await waitFor(() => expect(within(cut).getAllByRole("listitem")).toHaveLength(2));

  await act(async () => {
    stale.answer({ status: 200, body: { documents: [cutPage("04", "Standup 4", "Meeting notes")], nextCursor: null } });
  });
  expect(
    within(screen.getByRole("list", { name: "Cut at the text limit" }))
      .getAllByRole("listitem")
      .map((row) => row.textContent?.slice(0, 9)),
  ).toEqual(["Standup 1", "Standup 2"]);
});

// fails if: while the first page of a changed list is still loading, "Show all" pages on with the cursor of the old list
// and adds a document the new first page already has (#298, 2nd review of #353)
it("Show all waits for the first page of a changed list instead of paging on with the old cursor", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const firstMore = held();
  const secondMore = held();
  const changed = held();
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: [
        syncOf({ status: "syncing", documents: 812, truncated: 4 }),
        syncOf({ status: "syncing", documents: 900, truncated: 2 }),
      ],
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
      [documentsPath("skipped")]: NO_DOCUMENTS,
      [documentsPath("cut")]: [
        {
          status: 200,
          body: {
            documents: [
              cutPage("01", "Standup 1", "Meeting notes"),
              cutPage("02", "Standup 2", "Meeting notes"),
              cutPage("03", "Standup 3", "Meeting notes"),
            ],
            nextCursor: AFTER,
          },
        },
        changed.promise,
      ],
      [documentsPath("cut", `after=${AFTER}&limit=50`)]: [firstMore.promise, secondMore.promise],
    },
    `/library/connections/${NOTION.id}`,
  );

  const cut = await screen.findByRole("list", { name: "Cut at the text limit" });
  await waitFor(() => expect(within(cut).getAllByRole("listitem")).toHaveLength(3));
  fireEvent.click(screen.getByRole("button", { name: "Show all 4" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(await screen.findByRole("heading", { name: "Cut at the text limit · 2" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Show all 2" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Show all 2" }));

  await act(async () => {
    changed.answer({
      status: 200,
      body: {
        documents: [cutPage("03", "Standup 3", "Meeting notes"), cutPage("04", "Standup 4", "Meeting notes")],
        nextCursor: null,
      },
    });
  });
  await act(async () => {
    secondMore.answer({
      status: 200,
      body: { documents: [cutPage("04", "Standup 4", "Meeting notes")], nextCursor: null },
    });
    firstMore.answer({
      status: 200,
      body: { documents: [cutPage("04", "Standup 4", "Meeting notes")], nextCursor: null },
    });
  });
  expect(
    within(screen.getByRole("list", { name: "Cut at the text limit" }))
      .getAllByRole("listitem")
      .map((row) => row.textContent?.slice(0, 9)),
  ).toEqual(["Standup 3", "Standup 4"]);
});

// fails if: when the first page of a changed list cannot be read, "Show all" stays with the cursor of the old list
// (#298, 2nd review of #353)
it("a changed list that cannot be read leaves no Show all with the old cursor", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: [
        syncOf({ status: "syncing", documents: 812, truncated: 4 }),
        syncOf({ status: "syncing", documents: 900, truncated: 2 }),
      ],
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
      [documentsPath("skipped")]: NO_DOCUMENTS,
      [documentsPath("cut")]: [
        {
          status: 200,
          body: {
            documents: [
              cutPage("01", "Standup 1", "Meeting notes"),
              cutPage("02", "Standup 2", "Meeting notes"),
              cutPage("03", "Standup 3", "Meeting notes"),
            ],
            nextCursor: AFTER,
          },
        },
        new Error("network down"),
      ],
    },
    `/library/connections/${NOTION.id}`,
  );

  const cut = await screen.findByRole("list", { name: "Cut at the text limit" });
  await waitFor(() => expect(within(cut).getAllByRole("listitem")).toHaveLength(3));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(await screen.findByRole("heading", { name: "Cut at the text limit · 2" })).toBeVisible();
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: /^Show all/ })).toBeNull();
});

// fails if: across two syncs in a row, a page of "Show all" asked in the middle of each, with the cursor of the list
// before it, adds documents to the list after it (#298, 2nd review of #353)
it("Show all in the middle of two syncs in a row leaves only the newest list", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const LATER = "0199e5c2-7f3a-7b4c-8d5e-6f708192a9f2";
  const second = held();
  const third = held();
  const fromFirst = held();
  const fromSecond = [held(), held()];
  const standups = (...numbers: number[]) => numbers.map((n) => cutPage(`0${n}`, `Standup ${n}`, "Meeting notes"));
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: [
        syncOf({ status: "syncing", documents: 812, truncated: 4 }),
        syncOf({ status: "syncing", documents: 900, truncated: 3 }),
        syncOf({ status: "syncing", documents: 950, truncated: 2 }),
      ],
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
      [documentsPath("skipped")]: NO_DOCUMENTS,
      [documentsPath("cut")]: [
        { status: 200, body: { documents: standups(1, 2, 3), nextCursor: AFTER } },
        second.promise,
        third.promise,
      ],
      [documentsPath("cut", `after=${AFTER}&limit=50`)]: [fromFirst.promise],
      [documentsPath("cut", `after=${LATER}&limit=50`)]: fromSecond.map((more) => more.promise),
    },
    `/library/connections/${NOTION.id}`,
  );

  const cut = await screen.findByRole("list", { name: "Cut at the text limit" });
  await waitFor(() => expect(within(cut).getAllByRole("listitem")).toHaveLength(3));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(await screen.findByRole("heading", { name: "Cut at the text limit · 3" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show all 3" }));
  await act(async () => {
    second.answer({ status: 200, body: { documents: standups(1, 2, 3), nextCursor: LATER } });
  });
  fireEvent.click(screen.getByRole("button", { name: "Show all 3" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(await screen.findByRole("heading", { name: "Cut at the text limit · 2" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show all 2" }));

  await act(async () => {
    third.answer({ status: 200, body: { documents: standups(2, 3), nextCursor: null } });
  });
  await act(async () => {
    for (const more of [fromFirst, ...fromSecond]) {
      more.answer({ status: 200, body: { documents: standups(3), nextCursor: null } });
    }
  });
  expect(
    within(screen.getByRole("list", { name: "Cut at the text limit" }))
      .getAllByRole("listitem")
      .map((row) => row.textContent?.slice(0, 9)),
  ).toEqual(["Standup 2", "Standup 3"]);
});

// fails if: the choice of what to sync cannot open a page to show what is under it, or lets a page under a root be
// chosen apart from it (#298)
it("choosing what to sync opens a page into what is under it, which follows the root's choice", async () => {
  const wiki = ROOTS.body.roots[0];
  const roadmap = { id: "notion-0199e5c2-7f3a-7b4c-8d5e-6f708192a6d1", kind: "page", title: "Roadmap" };
  const specs = { id: "notion-database-0199e5c2-7f3a-7b4c-8d5e-6f708192a6d2", kind: "database", title: "Specs" };
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: { status: 200, body: NOT_STARTED },
      [`/api/library/connections/${NOTION.id}/roots`]: ROOTS,
      [`/api/library/connections/${NOTION.id}/children?nodeId=${wiki?.id}&kind=page`]: {
        status: 200,
        body: { children: [roadmap, specs] },
      },
    },
    `/library/connections/${NOTION.id}`,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Edit selection" }));
  const dialog = await screen.findByRole("dialog", { name: "Choose what to sync from Notion" });
  expect(within(dialog).queryByRole("button", { name: "Expand Meeting notes" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Expand Product wiki" }));

  const under = await within(dialog).findByRole("checkbox", { name: "Roadmap" });
  expect(under).not.toBeChecked();
  expect(under).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Product wiki" }));
  expect(within(dialog).getByRole("checkbox", { name: "Roadmap" })).toBeChecked();
  expect(within(dialog).getByRole("checkbox", { name: "Specs" })).toBeChecked();
  expect(within(dialog).getByRole("button", { name: "Expand Roadmap" })).toBeVisible();
  expect(within(dialog).queryByRole("button", { name: "Expand Specs" })).toBeNull();
  expect(api.requests.filter((request) => request.includes("/children"))).toHaveLength(1);
});

// fails if: a Connection is removed without asking first, the page stays on it once removed, or a Connection Rooms use
// is refused without saying how many (#316)
it("Remove on the page of a Connection asks first, a Connection Rooms use stays, and once removed the page goes back", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": [
        { status: 200, body: { connections: [NOTION] } },
        { status: 200, body: { connections: [] } },
      ],
      [`/api/library/connections/${NOTION.id}/sync`]: syncOf({ status: "synced", documents: 12 }),
      [`/api/library/connections/${NOTION.id}/roots`]: SELECTED_ROOTS,
      [`/api/library/connections/${NOTION.id}/documents?list=cut&limit=3`]: NO_DOCUMENTS,
      [`/api/library/connections/${NOTION.id}/documents?list=skipped&limit=3`]: NO_DOCUMENTS,
      "/api/library/files": NO_FILES,
      [`DELETE /api/library/connections/${NOTION.id}`]: [
        {
          status: 409,
          body: {
            type: "about:blank",
            title: "Rooms use this content",
            status: 409,
            code: "source_in_use",
            roomCount: 1,
            collectionCount: 1,
          },
        },
        { status: 204, body: null },
      ],
    },
    `/library/connections/${NOTION.id}`,
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Notion" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  const asked = await screen.findByRole("alertdialog", { name: "Remove Notion?" });
  expect(asked).toHaveTextContent(
    "Its sync stops, agents stop finding what it synced, and their citations of it show it as deleted. This can't be undone.",
  );
  fireEvent.click(within(asked).getByRole("button", { name: "Remove" }));
  expect(await within(asked).findByRole("alert")).toHaveTextContent(
    "Notion feeds 1 Collection used in 1 Room, so it wasn't removed. Take that Collection out of the Room first, then try again.",
  );
  // Cancel turned into Close, beside the X.
  const [close] = within(asked).getAllByRole("button", { name: "Close" });
  if (close) fireEvent.click(close);

  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Remove Notion?" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Remove" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Connections" })).toBeVisible();
  expect(api.requests.filter((request) => request.startsWith("DELETE"))).toEqual([
    `DELETE /api/library/connections/${NOTION.id}`,
    `DELETE /api/library/connections/${NOTION.id}`,
  ]);
});

const shownConnections = () =>
  within(screen.getByRole("list", { name: "Connections" }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

const chooseFilter = (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
};

// fails if: a filter shows a Connection in another state, Files leaves Connected or enters Not connected, or the count
// or the message of an empty view does not follow what is shown (#426)
it("the filters show only the Connections in the chosen state, with Files among the connected", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION, DRIVE] } },
      [`/api/library/connections/${NOTION.id}/sync`]: NEEDS_RECONNECTING,
      [`/api/library/connections/${DRIVE.id}/sync`]: syncOf({ status: "synced", documents: 42 }),
      "/api/library/files": NO_FILES,
    },
    "/library/connections",
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Connections" })).toBeVisible();
  await within(await screen.findByRole("listitem", { name: "Notion" })).findByText("Needs reconnecting");
  expect(shownConnections()).toEqual(["Notion", "Google Drive", "Files"]);
  expect(screen.getByText("3 Connections")).toBeVisible();

  chooseFilter("Connected");
  await waitFor(() => expect(shownConnections()).toEqual(["Google Drive", "Files"]));
  expect(screen.getByText("2 Connections")).toBeVisible();

  chooseFilter("Not connected");
  await waitFor(() => expect(shownConnections()).toEqual(["Notion"]));
  expect(screen.getByText("1 Connection")).toBeVisible();

  fireEvent.change(screen.getByRole("searchbox", { name: "Search Connections" }), { target: { value: "drive" } });
  expect(await screen.findByRole("heading", { name: "No matching Connections" })).toBeVisible();
  expect(screen.getByText("0 Connections")).toBeVisible();
});

// fails if: a ready provider's card does not lead to its Connection's page, or Files to its own (#738)
it("in the catalog, a connected provider and Files lead to their pages", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [DRIVE] } },
      [`/api/library/connections/${DRIVE.id}/sync`]: syncOf({ status: "synced", documents: 42 }),
      "/api/library/files": NO_FILES,
    },
    "/library/connections",
  );
  await within(await screen.findByRole("listitem", { name: "Google Drive" })).findByText("Synced");

  fireEvent.click(card(await openCatalog(), "Google Drive"));
  await waitFor(() => expect(window.location.pathname).toBe(`/library/connections/${DRIVE.id}`));
  expect(screen.queryByRole("dialog", { name: "Add connections" })).toBeNull();
});

// fails if: Add Connection opens before the Connections are read, or takes a Connection whose state is not read yet
// for one to reconnect (#738)
it("Add Connection waits for the Connections, and a Connection not read yet shows Connected", async () => {
  const connections = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": connections.promise,
      "/api/library/files": NO_FILES,
      // Its sync never answers in this test.
      [`/api/library/connections/${NOTION.id}/sync`]: Promise.withResolvers<{ status: number; body: unknown }>()
        .promise,
    },
    "/library/connections",
  );

  expect(await screen.findByRole("button", { name: "Add Connection" })).toBeDisabled();
  connections.resolve({ status: 200, body: { connections: [NOTION] } });

  expect(card(await openCatalog(), "Notion")).toHaveTextContent("Connected");
});

// fails if: the search does not filter the catalog by name and description, or says nothing when nothing is left
it("the catalog's search filters by name and description, and says when nothing matches", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": NO_CONNECTIONS,
      "/api/library/files": NO_FILES,
    },
    "/library/connections",
  );
  const catalog = await openCatalog();
  const names = () =>
    within(catalog)
      .queryAllByRole("listitem")
      .map((item) => item.getAttribute("aria-label"));
  const search = within(catalog).getByRole("searchbox", { name: "Search connections" });

  expect(
    within(catalog)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "NotionPages and databases your workspace keeps in Notion.",
    "Google DriveDocs, Sheets, Slides and files in Google Drive and shared drives.",
    "FilesConnectedFiles you upload to Agora, for every Collection to use.",
  ]);
  expect(within(card(catalog, "Files")).getByText("Connected").closest("[data-look]")).toHaveAttribute(
    "data-look",
    "secondary",
  );
  expect(within(catalog).getByRole("status")).toHaveTextContent(/^3 connections$/);
  fireEvent.change(search, { target: { value: "shared drives" } });
  expect(names()).toEqual(["Google Drive"]);
  expect(within(catalog).getByRole("status")).toHaveTextContent(/^1 connection$/);
  fireEvent.change(search, { target: { value: " NOTION " } });
  expect(names()).toEqual(["Notion"]);
  fireEvent.change(search, { target: { value: " zzz " } });
  expect(names()).toEqual([]);
  expect(within(catalog).getByRole("status")).toHaveTextContent(/^No connection matches "zzz"\.$/);
  // Esc closes the catalog, and it opens again from the start.
  fireEvent.keyDown(search, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add connections" })).toBeNull());
});

// fails if: choosing a provider does not open its Connect over the catalog, or Back does not go back to the catalog as
// it was, with its search (#738)
it("choosing a provider opens Connect over the catalog, and Back goes back to it as it was", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": NO_CONNECTIONS,
      "/api/library/files": NO_FILES,
    },
    "/library/connections",
  );
  const catalog = await openCatalog();
  fireEvent.change(within(catalog).getByRole("searchbox"), { target: { value: "drive" } });

  fireEvent.click(card(catalog, "Google Drive"));
  const connect = await screen.findByRole("dialog", { name: "Connect Google Drive" });
  fireEvent.click(within(connect).getByRole("button", { name: "Back" }));

  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Connect Google Drive" })).toBeNull());
  const back = screen.getByRole("dialog", { name: "Add connections" });
  expect(within(back).getByRole("searchbox")).toHaveValue("drive");
});

// fails if: Files in the catalog does not lead to the page of Files (#738)
it("Files in the catalog leads to the page of Files", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": NO_CONNECTIONS,
      "/api/library/files": NO_FILES,
    },
    "/library/connections",
  );

  fireEvent.click(card(await openCatalog(), "Files"));

  await waitFor(() => expect(window.location.pathname).toBe("/library/connections/files"));
});

// fails if: Add Connection takes a Connection that needs reconnecting for a ready one, so it cannot be reconnected from
// there, or lets a ready provider be connected a second time instead of opening its page (#426; #738, the catalog)
it("Add Connection offers Reconnect for a Connection that needs it, and leads a ready one to its page", async () => {
  const authorizationUrl = "https://oauth.fake.test/notion/authorize?state=s3";
  const { api, visited } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION, DRIVE] } },
      [`/api/library/connections/${NOTION.id}/sync`]: NEEDS_RECONNECTING,
      [`/api/library/connections/${DRIVE.id}/sync`]: syncOf({ status: "synced", documents: 42 }),
      "/api/library/files": NO_FILES,
      [`POST /api/library/connections/${NOTION.id}/reconnect`]: { status: 200, body: { authorizationUrl } },
    },
    "/library/connections",
  );
  await within(await screen.findByRole("listitem", { name: "Notion" })).findByText("Needs reconnecting");

  const catalog = await openCatalog();
  expect(card(catalog, "Google Drive")).toHaveTextContent("Connected");
  expect(card(catalog, "Notion")).toHaveTextContent("Reconnect");
  const lookOf = (name: string, state: string) =>
    within(card(catalog, name)).getByText(state).closest("[data-look]")?.getAttribute("data-look");
  expect([lookOf("Google Drive", "Connected"), lookOf("Notion", "Reconnect")]).toEqual(["secondary", "destructive"]);
  fireEvent.click(card(catalog, "Notion"));

  const dialog = await screen.findByRole("dialog", { name: "Reconnect Notion" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Continue to Notion" }));
  await screen.findByText("Opening Notion…");
  expect(api.requests).toContain(`POST /api/library/connections/${NOTION.id}/reconnect`);
  expect(visited).toEqual([authorizationUrl]);
});

// fails if: the end of Edit selection on a Connection's page does not lead to a Collection of that Connection
it("on a Connection's page, the end of Edit selection leads to New collection from that Connection", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [NOTION] } },
      [`/api/library/connections/${NOTION.id}/sync`]: { status: 200, body: NOT_STARTED },
      [`/api/library/connections/${NOTION.id}/roots`]: [ROOTS, ROOTS, CHOSEN],
      [`PUT /api/library/connections/${NOTION.id}/selection`]: { status: 202, body: SYNCING },
      "/api/library/data-sources": {
        status: 200,
        body: { dataSources: [{ id: NOTION_SOURCE, name: "Notion", kind: "notion" }] },
      },
    },
    `/library/connections/${NOTION.id}`,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Edit selection" }));
  const dialog = await screen.findByRole("dialog", { name: "Choose what to sync from Notion" });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Product wiki" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Start syncing" }));
  const end = await screen.findByRole("dialog", { name: "Syncing from Notion" });
  fireEvent.click(within(end).getByRole("button", { name: "Create a Collection from it" }));

  await waitFor(() => expect(window.location.pathname).toBe(`/library/collections/new/from/${NOTION.id}`));
  expect(await screen.findByRole("heading", { level: 1, name: "New collection" })).toBeVisible();
});

// fails if: an Owner's empty Collections does not lead to Connections
it("an Owner's empty Collections leads to Connections", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
      "/api/library/connections": NO_CONNECTIONS,
      "/api/library/files": NO_FILES,
    },
    "/library/collections",
  );

  fireEvent.click(await screen.findByRole("button", { name: "Go to Connections" }));

  await waitFor(() => expect(window.location.pathname).toBe("/library/connections"));
  expect(await screen.findByRole("heading", { level: 1, name: "Connections" })).toBeVisible();
});
