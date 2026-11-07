import type { CollectionResponse } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { readFailureText } from "@/lib/read-failure.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { wasRead, writes } from "@/testing/requests.ts";
import { CollectionEditor } from "./collection-editor.tsx";

const NOTION = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a1";
const FILES = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a3";
const DATA_SOURCES = {
  status: 200,
  body: {
    dataSources: [
      { id: NOTION, name: "Notion", kind: "notion" },
      { id: FILES, name: "Files", kind: "upload" },
    ],
  },
};
const NOTION_ROOTS = {
  status: 200,
  body: {
    nodes: [
      { id: "wiki", title: "Product wiki", kind: "notion_page", hasChildren: true },
      { id: "notes", title: "Meeting notes", kind: "notion_database", hasChildren: false },
    ],
    nextCursor: null,
  },
};
const WIKI_CHILDREN = {
  status: 200,
  body: { nodes: [{ id: "roadmap", title: "Roadmap", kind: "notion_page", hasChildren: false }], nextCursor: null },
};
const NODES = `/api/library/data-sources/${NOTION}/nodes`;

const DOCS: CollectionResponse = {
  id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c1",
  name: "Product docs",
  items: [
    { dataSourceId: NOTION, nodeId: "roadmap", title: "Roadmap", nodeKind: "notion_page" },
    { dataSourceId: FILES, nodeId: null, title: "Files", nodeKind: null },
  ],
  createdAt: "2026-10-05T10:00:00.000Z",
  canManage: true,
};

function renderEditor(
  routes: Parameters<typeof fakeApiFetch>[0],
  collectionId: string | null = null,
  failureText: (failure: Parameters<typeof readFailureText>[0]) => string = () => "Could not reach Agora.",
) {
  const api = fakeApiFetch({ "/api/library/data-sources": DATA_SOURCES, ...routes });
  const saved: string[] = [];
  render(
    <CollectionEditor
      client={createApiClient({ fetch: api.fetch })}
      collectionId={collectionId}
      failureText={failureText}
      onSignedOut={() => saved.push("signed out")}
      onCancel={() => saved.push("cancel")}
      onSaved={(id) => saved.push(id)}
    />,
  );
  return { api, saved };
}

const selected = () =>
  within(screen.getByRole("list", { name: "Selected" }))
    .queryAllByRole("listitem")
    .map((item) => item.textContent);

// fails if: a Reader opening the edit address sees a form the server will refuse to save
it("hides the edit form from a Reader", async () => {
  const reader = { ...DOCS, canManage: false, canManageContent: false };
  const { api } = renderEditor({ [`/api/collections/${DOCS.id}`]: { status: 200, body: reader } }, DOCS.id);

  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
  expect(screen.queryByText(/You can edit this Collection/)).toBeNull();
  expect(api.requests).not.toContain("GET /api/library/data-sources");
});

// fails if: the tree reads every level up front instead of when a node opens, or the picked items are not what is sent
it("expanding a node loads its children, and the Collection is created with the node and the whole Connection picked", async () => {
  const { api, saved } = renderEditor({
    [NODES]: NOTION_ROOTS,
    [`${NODES}?parentId=wiki`]: WIKI_CHILDREN,
    "POST /api/collections": { status: 201, body: DOCS },
  });

  const notion = await screen.findByRole("button", { name: "Expand Notion" });
  expect(wasRead(api.requests, NODES)).toBe(false);
  fireEvent.click(notion);
  const wiki = await screen.findByRole("button", { name: "Expand Product wiki" });
  expect(api.requests).toContain(`GET ${NODES}`);
  expect(api.requests).not.toContain(`GET ${NODES}?parentId=wiki`);
  fireEvent.click(wiki);
  expect(api.requests).toContain(`GET ${NODES}?parentId=wiki`);
  fireEvent.click(await screen.findByRole("checkbox", { name: "Roadmap" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Files" }));

  expect(screen.getByRole("checkbox", { name: "Product wiki" })).toBePartiallyChecked();
  expect(screen.getByRole("checkbox", { name: "Notion" })).toBePartiallyChecked();
  expect(selected()).toEqual(["RoadmapNotion · Product wiki · Page", "FilesEverything in this Connection"]);
  expect(screen.getByText("Selected · 2")).toBeInTheDocument();

  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Product docs" } });
  const audience = screen.queryByRole("combobox", { name: "Audience" });
  if (audience instanceof HTMLSelectElement && audience.value === "")
    fireEvent.change(audience, { target: { value: "restricted" } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));

  await waitFor(() => expect(saved).toEqual([DOCS.id]));
  expect(api.bodies).toEqual([
    {
      name: "Product docs",
      audience: "restricted",
      description: "",
      items: [{ dataSourceId: NOTION, nodeId: "roadmap" }, { dataSourceId: FILES }],
    },
  ]);
});

// fails if: a parent picked keeps, beside it, what was picked under it, which it already holds
it("picking a node takes out what was picked under it, and its children show as included", async () => {
  renderEditor({ [NODES]: NOTION_ROOTS, [`${NODES}?parentId=wiki`]: WIKI_CHILDREN });

  fireEvent.click(await screen.findByRole("button", { name: "Expand Notion" }));
  fireEvent.click(await screen.findByRole("button", { name: "Expand Product wiki" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Roadmap" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Product wiki" }));

  expect(selected()).toEqual(["Product wikiNotion · Page"]);
  const roadmap = screen.getByRole("checkbox", { name: "Roadmap" });
  expect(roadmap).toBeChecked();
  expect(roadmap).toBeDisabled();
});

// fails if: a Collection without a name is sent to the API
it("creating without a name says so under the field and sends nothing", async () => {
  const { api } = renderEditor({});

  await screen.findByRole("button", { name: "Create collection" });
  const audience = screen.queryByRole("combobox", { name: "Audience" });
  if (audience instanceof HTMLSelectElement && audience.value === "")
    fireEvent.change(audience, { target: { value: "restricted" } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));

  expect(await screen.findByText("Enter a name for the Collection.")).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Name" })).toHaveAttribute("aria-invalid", "true");
  expect(writes(api.requests)).toEqual([]);
});

// fails if: a workspace with no Connection gets an empty tree with nothing to say
it("without Connections the tree says there are none yet", async () => {
  renderEditor({ "/api/library/data-sources": { status: 200, body: { dataSources: [] } } });

  expect(await screen.findByRole("heading", { name: "No connections yet" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Nothing selected" })).toBeInTheDocument();
});

// fails if: editing loses the items the Collection had, or sends a change that was not made
it("editing starts from the Collection's items and sends the new name and the items kept", async () => {
  const { api, saved } = renderEditor(
    {
      [`/api/collections/${DOCS.id}`]: { status: 200, body: DOCS },
      [`PATCH /api/collections/${DOCS.id}`]: { status: 204, body: null },
      [`PUT /api/collections/${DOCS.id}/items`]: { status: 204, body: null },
    },
    DOCS.id,
  );

  await waitFor(() => expect(selected()).toEqual(["RoadmapNotion · Page", "FilesEverything in this Connection"]));
  expect(screen.getByRole("heading", { name: "Edit Product docs" })).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Files" })).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Remove Files" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Docs" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  await waitFor(() => expect(saved).toEqual([DOCS.id]));
  expect(api.bodies).toEqual([{ name: "Docs" }, { items: [{ dataSourceId: NOTION, nodeId: "roadmap" }] }]);
});

// fails if: after the name went through and the items failed, the next save compares with the name of before
it("after a save that renamed but failed on the items, the next save sends the name asked for", async () => {
  const { api, saved } = renderEditor(
    {
      [`/api/collections/${DOCS.id}`]: { status: 200, body: DOCS },
      [`PATCH /api/collections/${DOCS.id}`]: [
        { status: 204, body: null },
        { status: 204, body: null },
      ],
      [`PUT /api/collections/${DOCS.id}/items`]: [
        { status: 500, body: { type: "about:blank", title: "Internal error", status: 500, code: "internal" } },
        { status: 204, body: null },
      ],
    },
    DOCS.id,
  );

  await waitFor(() => expect(selected()).toEqual(["RoadmapNotion · Page", "FilesEverything in this Connection"]));
  fireEvent.click(screen.getByRole("button", { name: "Remove Files" }));
  const name = screen.getByRole("textbox", { name: "Name" });
  fireEvent.change(name, { target: { value: "Changed" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText("Could not reach Agora.")).toBeInTheDocument();

  fireEvent.change(name, { target: { value: "Product docs" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  await waitFor(() => expect(saved).toEqual([DOCS.id]));
  expect(api.bodies).toEqual([
    { name: "Changed" },
    { items: [{ dataSourceId: NOTION, nodeId: "roadmap" }] },
    { name: "Product docs" },
    { items: [{ dataSourceId: NOTION, nodeId: "roadmap" }] },
  ]);
});

// fails if: a name another Collection has is not said under the field
it("a name another Collection has is refused under the field", async () => {
  renderEditor({
    "POST /api/collections": {
      status: 409,
      body: {
        type: "about:blank",
        title: "The name is taken",
        status: 409,
        code: "collection_name_taken",
        detail: "name: Another Collection in this workspace has this name.",
      },
    },
  });

  fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), { target: { value: "Product docs" } });
  const audience = screen.queryByRole("combobox", { name: "Audience" });
  if (audience instanceof HTMLSelectElement && audience.value === "")
    fireEvent.change(audience, { target: { value: "restricted" } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));

  expect(await screen.findByText("Another Collection in this workspace has this name.")).toBeInTheDocument();
});

// fails if: an item the Collection had, once the tree shows where it is, leaves its parent unmarked and its path short
it("editing marks the parents of the items the Collection had once the tree shows them", async () => {
  renderEditor(
    {
      [`/api/collections/${DOCS.id}`]: { status: 200, body: DOCS },
      [NODES]: NOTION_ROOTS,
      [`${NODES}?parentId=wiki`]: WIKI_CHILDREN,
    },
    DOCS.id,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Expand Notion" }));
  fireEvent.click(await screen.findByRole("button", { name: "Expand Product wiki" }));

  await waitFor(() => expect(screen.getByRole("checkbox", { name: "Product wiki" })).toBePartiallyChecked());
  expect(selected()).toEqual(["RoadmapNotion · Product wiki · Page", "FilesEverything in this Connection"]);
});

/** #652: the API's answer while a service of the Library is down. */
const LIBRARY_DOWN = {
  status: 503,
  body: {
    type: "about:blank",
    title: "Library unavailable",
    status: 503,
    code: "library_unavailable",
    detail: "The Library is unavailable right now. Try again in a moment.",
  },
};

// fails if: with the Library down, New collection shows a generic error, offers no way to try again, or Try again
// does not read the sources again (#652)
it("with the Library down, New collection says so with Try again, which reads the sources again", async () => {
  const { api } = renderEditor({ "/api/library/data-sources": [LIBRARY_DOWN, DATA_SOURCES] }, null, readFailureText);

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("The Library is unavailable right now.");
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));

  expect(await screen.findByRole("textbox", { name: "Name" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.requests.filter((request) => request === "GET /api/library/data-sources")).toHaveLength(2);
});

// fails if: creating while the Library is down shows a generic error, or Try again does not send the Collection again
it("creating while the Library is down says so with Try again, which sends the Collection again", async () => {
  const { api, saved } = renderEditor(
    { "POST /api/collections": [LIBRARY_DOWN, { status: 201, body: DOCS }] },
    null,
    readFailureText,
  );
  fireEvent.click(await screen.findByRole("checkbox", { name: "Files" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Product docs" } });
  const audience = screen.queryByRole("combobox", { name: "Audience" });
  if (audience instanceof HTMLSelectElement && audience.value === "")
    fireEvent.change(audience, { target: { value: "restricted" } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("The Library is unavailable right now.");
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));

  await waitFor(() => expect(saved).toEqual([DOCS.id]));
  expect(api.bodies).toEqual([
    { name: "Product docs", audience: "restricted", description: "", items: [{ dataSourceId: FILES }] },
    { name: "Product docs", audience: "restricted", description: "", items: [{ dataSourceId: FILES }] },
  ]);
});

// #739: New collection opened from a Connection, after choosing what it syncs.

const CONNECTION = {
  id: "connection_0199e5c2-7f3a-7b4c-8d5e-6f708192a5c1",
  kind: "notion",
  name: "Notion",
  state: "authorized",
  connectedBy: { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a5d1", name: "Ana Lima" },
  connectedAt: "2026-10-03T12:00:00.000Z",
  account: { id: "notion-workspace-1", name: "Acme HQ", email: "agora-admin@acme.com" },
};
const WIKI = "notion-0199e5c2-7f3a-7b4c-8d5e-6f708192a6c1";
const MEETINGS = "notion-database-0199e5c2-7f3a-7b4c-8d5e-6f708192a6c2";
const CONNECTION_ROOTS = {
  status: 200,
  body: {
    roots: [
      { id: WIKI, kind: "page", title: "Product wiki", selected: true },
      { id: "notion-0199e5c2-7f3a-7b4c-8d5e-6f708192a6c3", kind: "page", title: "Drafts", selected: false },
      { id: MEETINGS, kind: "database", title: "Meeting notes", selected: true },
    ],
    readAt: "2026-10-23T09:00:00.000Z",
    reading: false,
  },
};

function renderFromConnection(routes: Parameters<typeof fakeApiFetch>[0], signedOut: string[] = []) {
  const api = fakeApiFetch({
    "/api/library/data-sources": DATA_SOURCES,
    "/api/library/connections": { status: 200, body: { connections: [CONNECTION] } },
    [`/api/library/connections/${CONNECTION.id}/roots`]: CONNECTION_ROOTS,
    ...routes,
  });
  const saved: string[] = [];
  render(
    <CollectionEditor
      client={createApiClient({ fetch: api.fetch })}
      collectionId={null}
      fromConnectionId={CONNECTION.id}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => signedOut.push("signed out")}
      onCancel={() => saved.push("cancel")}
      onSaved={(id) => saved.push(id)}
    />,
  );
  return { api, saved };
}

// fails if: New collection from a Connection opens empty, picks a root the Connection does not sync, or sends other
// items than the roots it syncs, under its data source
it("from a Connection, New collection opens with the roots it syncs picked and a name from them, and creates with them", async () => {
  const { api, saved } = renderFromConnection({ "POST /api/collections": { status: 201, body: DOCS } });

  expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Notion · Product wiki and Meeting notes");
  expect(selected()).toEqual(["Product wikiNotion · Page", "Meeting notesNotion · Database"]);
  expect(screen.getByText("Selected · 2")).toBeInTheDocument();

  const audience = screen.queryByRole("combobox", { name: "Audience" });
  if (audience instanceof HTMLSelectElement && audience.value === "")
    fireEvent.change(audience, { target: { value: "restricted" } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));

  await waitFor(() => expect(saved).toEqual([DOCS.id]));
  expect(api.bodies).toEqual([
    {
      name: "Notion · Product wiki and Meeting notes",
      audience: "restricted",
      description: "",
      items: [
        { dataSourceId: NOTION, nodeId: WIKI },
        { dataSourceId: NOTION, nodeId: MEETINGS },
      ],
    },
  ]);
});

// fails if: a root not yet in the Library, while the first sync runs, is said to be gone instead of on its way
it("from a Connection whose first sync has not reached a root yet, creating says to wait for the sync and try again", async () => {
  renderFromConnection({
    "POST /api/collections": {
      status: 400,
      body: {
        type: "about:blank",
        title: "An item is not available",
        status: 400,
        code: "node_not_found",
        detail: "items: One of the pages or folders chosen is no longer in its data source.",
      },
    },
  });

  await screen.findByRole("button", { name: "Create collection" });
  const audience = screen.queryByRole("combobox", { name: "Audience" });
  if (audience instanceof HTMLSelectElement && audience.value === "")
    fireEvent.change(audience, { target: { value: "restricted" } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));

  expect(
    await screen.findByText(
      "Notion is still syncing what you chose. Try again once its first documents show on the Connection.",
    ),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
});

const refused = (status: number, code: string, detail: string) => ({
  status,
  body: { type: "about:blank", title: "Refused", status, code, detail },
});
const NODE_GONE = refused(
  400,
  "node_not_found",
  "items: One of the pages or folders chosen is no longer in its data source.",
);

// fails if: Create Collection reads a Connection it does not start from, or says a Connection's sync is on its way
it("New collection from Create Collection reads no Connection, and a node gone is said as the API says it", async () => {
  const { api } = renderEditor({ [NODES]: NOTION_ROOTS, "POST /api/collections": NODE_GONE });

  fireEvent.click(await screen.findByRole("button", { name: "Expand Notion" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Product wiki" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Docs" } });
  const audience = screen.queryByRole("combobox", { name: "Audience" });
  if (audience instanceof HTMLSelectElement && audience.value === "")
    fireEvent.change(audience, { target: { value: "restricted" } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));

  expect(await screen.findByText("One of the pages or folders chosen is no longer in its data source.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(wasRead(api.requests, "/api/library/connections")).toBe(false);
});

// fails if: a refusal without a field loses its message, or is taken for the Connection's sync on its way
it("a refusal that names no field shows its message, without Try again", async () => {
  renderFromConnection({ "POST /api/collections": refused(403, "forbidden", "Only Owners manage Collections.") });

  await screen.findByRole("button", { name: "Create collection" });
  const audience = screen.queryByRole("combobox", { name: "Audience" });
  if (audience instanceof HTMLSelectElement && audience.value === "")
    fireEvent.change(audience, { target: { value: "restricted" } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));

  expect(await screen.findByText("Only Owners manage Collections.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: the session ending while the Connection is read is not followed by going to sign in
it("from a Connection, a session that ended while reading it signs out", async () => {
  const signedOut: string[] = [];
  renderFromConnection(
    { [`/api/library/connections/${CONNECTION.id}/roots`]: refused(401, "unauthorized", "Sign in again.") },
    signedOut,
  );

  await waitFor(() => expect(signedOut).toEqual(["signed out"]));
  expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
});

// fails if: with the Library down, New collection from a Connection breaks instead of offering to try again
it("from a Connection with the Library down, New collection says so with Try again", async () => {
  renderFromConnection({
    "/api/library/data-sources": refused(503, "library_unavailable", "The Library did not answer."),
  });

  expect(await screen.findByRole("button", { name: "Try again" })).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
});

// fails if: the form shows before what the Connection syncs is picked, so what is typed meanwhile is replaced
it("from a Connection, the form waits for what the Connection syncs", async () => {
  let answer: (reply: { status: number; body: unknown }) => void = () => undefined;
  renderFromConnection({
    [`/api/library/connections/${CONNECTION.id}/roots`]: new Promise((resolve) => {
      answer = resolve;
    }),
  });

  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull());
  answer(CONNECTION_ROOTS);
  expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Notion · Product wiki and Meeting notes");
});

// fails if: an Owner cannot explicitly choose the audience and describe a new Collection
it("creating a Collection sends its explicit audience and description", async () => {
  const { api, saved } = renderEditor({ "POST /api/collections": { status: 201, body: DOCS } });
  await screen.findByRole("textbox", { name: "Name" });
  expect(screen.queryByRole("textbox", { name: "Description" })).toBeInTheDocument();
  expect(
    screen.queryByText("An Owner chooses the connected content. You can edit this Collection and manage its access."),
  ).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "People policies" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Description" }), {
    target: { value: "Policies for everyone" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Audience" }), { target: { value: "open" } });
  const audience = screen.queryByRole("combobox", { name: "Audience" });
  if (audience instanceof HTMLSelectElement && audience.value === "")
    fireEvent.change(audience, { target: { value: "restricted" } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));
  await waitFor(() => expect(saved).toEqual([DOCS.id]));
  expect(api.bodies).toEqual([
    { name: "People policies", items: [], audience: "open", description: "Policies for everyone" },
  ]);
});

// fails if: creation silently defaults the audience, or saving lets it change while the request is pending
it("requires an explicit audience and locks it while creating", async () => {
  const reply = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api, saved } = renderEditor({ "POST /api/collections": reply.promise });
  fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), { target: { value: "People policies" } });
  const audience = screen.getByRole("combobox", { name: "Audience" });
  expect(audience).toBeEnabled();
  expect(audience).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));
  expect(await screen.findByText("Choose who can read this Collection.")).toBeVisible();
  expect(writes(api.requests)).toEqual([]);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  fireEvent.change(audience, { target: { value: "open" } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));
  expect(audience).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Name" })).toHaveAttribute("readonly");
  await waitFor(() =>
    expect(api.bodies).toEqual([{ name: "People policies", description: "", audience: "open", items: [] }]),
  );
  reply.resolve({ status: 201, body: DOCS });
  await waitFor(() => expect(saved).toEqual([DOCS.id]));
});
// fails if: a maintainer reads global sources, loses the description or writes content while editing metadata
it("a maintainer edits only metadata and keeps the original audience locked", async () => {
  const { api, saved } = renderEditor(
    {
      [`/api/collections/${DOCS.id}`]: {
        status: 200,
        body: { ...DOCS, description: "Our knowledge", audience: "open", canManageContent: false },
      },
      [`PATCH /api/collections/${DOCS.id}`]: { status: 204, body: null },
    },
    DOCS.id,
  );
  expect(await screen.findByRole("textbox", { name: "Description" })).toHaveValue("Our knowledge");
  expect(screen.getByRole("combobox", { name: "Audience" })).toHaveValue("open");
  expect(screen.getByRole("combobox", { name: "Audience" })).toBeDisabled();
  expect(
    screen.getByText("An Owner chooses the connected content. You can edit this Collection and manage its access."),
  ).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Content" })).toBeNull();
  expect(api.requests).not.toContain("GET /api/library/data-sources");
  fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "Updated knowledge" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(saved).toEqual([DOCS.id]));
  expect(writes(api.requests)).toEqual([`PATCH /api/collections/${DOCS.id}`]);
  expect(api.bodies).toEqual([{ name: "Product docs", description: "Updated knowledge" }]);
});
// fails if: a legacy Collection loses its restricted default or cannot save only a description
it("an Owner edits a legacy Collection's description without changing its audience or items", async () => {
  const { api, saved } = renderEditor(
    {
      [`/api/collections/${DOCS.id}`]: { status: 200, body: DOCS },
      [`PATCH /api/collections/${DOCS.id}`]: { status: 204, body: null },
    },
    DOCS.id,
  );
  expect(await screen.findByRole("textbox", { name: "Description" })).toHaveValue("");
  expect(screen.getByRole("combobox", { name: "Audience" })).toHaveValue("restricted");
  expect(screen.getByRole("combobox", { name: "Audience" })).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "Notes" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(saved).toEqual([DOCS.id]));
  expect(api.bodies).toEqual([{ name: "Product docs", description: "Notes" }]);
});
// fails if: an editing source failure is ignored, or the retry does not read the sources again
it("an Owner retries sources that failed after the Collection loaded", async () => {
  const { api } = renderEditor(
    {
      [`/api/collections/${DOCS.id}`]: { status: 200, body: DOCS },
      "/api/library/data-sources": [LIBRARY_DOWN, DATA_SOURCES],
    },
    DOCS.id,
    readFailureText,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Product docs");
  expect(api.requests.filter((r) => r === "GET /api/library/data-sources")).toHaveLength(2);
});
// fails if: a tree request ending the session neither signs out nor suppresses a misleading error
it("an ended session while reading tree nodes signs out", async () => {
  const { saved } = renderEditor({ [NODES]: { status: 401, body: {} } });
  fireEvent.click(await screen.findByRole("button", { name: /Notion/ }));
  await waitFor(() => expect(saved).toEqual(["signed out"]));
  expect(screen.queryByText("Could not reach Agora.")).toBeNull();
});

// fails if: switching the mounted editor keeps the previous Collection and updates it instead of creating a new one
it("switching from editing to creation clears the previous metadata and selection", async () => {
  const api = fakeApiFetch({
    "/api/library/data-sources": DATA_SOURCES,
    [`/api/collections/${DOCS.id}`]: {
      status: 200,
      body: { ...DOCS, description: "Previous notes", audience: "open" },
    },
    "POST /api/collections": { status: 201, body: DOCS },
  });
  const saved: string[] = [];
  const props = {
    client: createApiClient({ fetch: api.fetch }),
    failureText: () => "Could not reach Agora.",
    onSignedOut: () => saved.push("signed out"),
    onCancel: () => saved.push("cancel"),
    onSaved: (id: string) => saved.push(id),
  };
  const view = render(<CollectionEditor {...props} collectionId={DOCS.id} />);
  expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Product docs");
  view.rerender(<CollectionEditor {...props} collectionId={null} />);
  expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("");
  expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("");
  expect(screen.getByRole("combobox", { name: "Audience" })).toHaveValue("");
  expect(screen.getByText("Nothing selected")).toBeVisible();
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "New docs" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Audience" }), { target: { value: "restricted" } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));
  await waitFor(() => expect(saved).toEqual([DOCS.id]));
  expect(writes(api.requests)).toEqual(["POST /api/collections"]);
  expect(api.bodies).toEqual([{ name: "New docs", description: "", audience: "restricted", items: [] }]);
});

// fails if: an old Collection, source tree or Connection selection overwrites the editor opened afterwards
it.each([
  ["collection", false],
  ["sources", false],
  ["connection", false],
  ["collection", true],
  ["sources", true],
  ["connection", true],
] as const)("ignores an old %s response after switching editors (ended session: %s)", async (pending, endedSession) => {
  const old = Promise.withResolvers<{ status: number; body: unknown }>();
  const next = {
    ...DOCS,
    id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c2",
    name: "Next docs",
    description: "Next notes",
    audience: "restricted",
    canManageContent: false,
  };
  const api = fakeApiFetch({
    "/api/library/data-sources": pending === "sources" ? old.promise : DATA_SOURCES,
    [`/api/collections/${DOCS.id}`]: pending === "collection" ? old.promise : { status: 200, body: DOCS },
    [`/api/collections/${next.id}`]: { status: 200, body: next },
    "/api/library/connections": { status: 200, body: { connections: [CONNECTION] } },
    [`/api/library/connections/${CONNECTION.id}/roots`]: old.promise,
  });
  const actions: string[] = [];
  const props = {
    client: createApiClient({ fetch: api.fetch }),
    failureText: () => "Could not reach Agora.",
    onSignedOut: () => actions.push("signed out"),
    onCancel: () => actions.push("cancel"),
    onSaved: () => actions.push("saved"),
  };
  const view = render(
    <CollectionEditor
      {...props}
      collectionId={pending === "connection" ? null : DOCS.id}
      fromConnectionId={pending === "connection" ? CONNECTION.id : null}
    />,
  );
  const url =
    pending === "sources"
      ? "GET /api/library/data-sources"
      : pending === "connection"
        ? `GET /api/library/connections/${CONNECTION.id}/roots`
        : `GET /api/collections/${DOCS.id}`;
  await waitFor(() => expect(api.requests).toContain(url));
  view.rerender(<CollectionEditor {...props} collectionId={next.id} />);
  expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Next docs");
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "My draft" } });
  await act(async () => {
    old.resolve(
      endedSession
        ? { status: 401, body: {} }
        : pending === "sources"
          ? DATA_SOURCES
          : pending === "connection"
            ? CONNECTION_ROOTS
            : { status: 200, body: DOCS },
    );
  });
  expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("My draft");
  expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("Next notes");
  expect(screen.getByRole("combobox", { name: "Audience" })).toHaveValue("restricted");
  expect(screen.queryByRole("heading", { name: "Content" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(actions).toEqual([]);
  expect(api.signals[api.requests.indexOf(url)]?.aborted).toBe(true);
});
// fails if: saving an unchanged Collection renames it or rewrites its content
it("saving unchanged metadata and content completes without a write", async () => {
  const { api, saved } = renderEditor({ [`/api/collections/${DOCS.id}`]: { status: 200, body: DOCS } }, DOCS.id);
  fireEvent.click(await screen.findByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(saved).toEqual([DOCS.id]));
  expect(writes(api.requests)).toEqual([]);
});
// fails if: invalid metadata outside the name is silently submitted or reported as a name error
it("shows a description validation error without sending a request", async () => {
  const { api } = renderEditor({});
  fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), { target: { value: "Docs" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Audience" }), { target: { value: "restricted" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "x".repeat(2001) } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));
  expect(await screen.findByText(/2000/)).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Name" })).toHaveAttribute("aria-invalid", "false");
  expect(writes(api.requests)).toEqual([]);
});

// fails if: choosing the audience leaves a validation message saying no audience was chosen
it("clears the audience validation message when the choice is corrected", async () => {
  renderEditor({});
  fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), { target: { value: "Docs" } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));
  expect(await screen.findByText("Choose who can read this Collection.")).toBeVisible();
  fireEvent.change(screen.getByRole("combobox", { name: "Audience" }), { target: { value: "open" } });
  expect(screen.queryByText("Choose who can read this Collection.")).toBeNull();
});

// fails if: an error from reading the source tree is replaced with null while the session is still valid
it("shows a source tree failure without signing out", async () => {
  const { saved } = renderEditor({ [NODES]: { status: 500, body: {} } });
  fireEvent.click(await screen.findByRole("button", { name: "Expand Notion" }));
  expect(await screen.findByText("Could not reach Agora.")).toBeVisible();
  expect(saved).toEqual([]);
});

// fails if: a loaded editor is reused for another id while that Collection is still being read
it("hides the previous form until the next Collection is loaded", async () => {
  const pending = Promise.withResolvers<{ status: number; body: unknown }>();
  const next = { ...DOCS, id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c2", name: "Next docs" };
  const api = fakeApiFetch({
    "/api/library/data-sources": DATA_SOURCES,
    [`/api/collections/${DOCS.id}`]: { status: 200, body: DOCS },
    [`/api/collections/${next.id}`]: pending.promise,
  });
  const props = {
    client: createApiClient({ fetch: api.fetch }),
    failureText: () => "Could not reach Agora.",
    onSignedOut: () => undefined,
    onCancel: () => undefined,
    onSaved: () => undefined,
  };
  const view = render(<CollectionEditor {...props} collectionId={DOCS.id} />);
  await screen.findByRole("textbox", { name: "Name" });
  view.rerender(<CollectionEditor {...props} collectionId={next.id} />);
  expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
  await act(async () => {
    pending.resolve({ status: 200, body: next });
  });
  expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Next docs");
});

// fails if: an aborted source read leaves an error in the same mounted editor after its client is replaced
it.each([null, DOCS.id])(
  "replacing the client of editor %s ignores the old source cancellation",
  async (collectionId) => {
    const pending = Promise.withResolvers<{ status: number; body: unknown }>();
    const routes = { [`/api/collections/${DOCS.id}`]: { status: 200, body: DOCS } };
    const old = fakeApiFetch({ ...routes, "/api/library/data-sources": pending.promise });
    const next = fakeApiFetch({ ...routes, "/api/library/data-sources": DATA_SOURCES });
    const props = {
      collectionId,
      failureText: () => "Could not reach Agora.",
      onSignedOut: () => undefined,
      onCancel: () => undefined,
      onSaved: () => undefined,
    };
    const view = render(<CollectionEditor {...props} client={createApiClient({ fetch: old.fetch })} />);
    await waitFor(() => expect(old.requests).toContain("GET /api/library/data-sources"));
    view.rerender(<CollectionEditor {...props} client={createApiClient({ fetch: next.fetch })} />);
    await screen.findByRole("textbox", { name: "Name" });
    expect(screen.queryByText("Could not reach Agora.")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      pending.resolve(DATA_SOURCES);
    });
    expect(screen.queryByText("Could not reach Agora.")).toBeNull();
  },
);

// fails if: the editor offers to remove a file of the Collection's own folder, which a save would silently keep (#955)
it("a file of the Collection's folder shows as Collection files, without a remove the save would ignore", async () => {
  const withFile: CollectionResponse = {
    ...DOCS,
    items: [
      ...DOCS.items,
      {
        dataSourceId: "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a9",
        nodeId: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a4f1",
        title: "handbook.md",
        nodeKind: "file",
        inCollectionFolder: true,
      },
    ],
  };
  renderEditor({ [`/api/collections/${DOCS.id}`]: { status: 200, body: withFile } }, DOCS.id);

  await waitFor(() =>
    expect(selected()).toEqual([
      "RoadmapNotion · Page",
      "FilesEverything in this Connection",
      "handbook.mdCollection files · File",
    ]),
  );
  expect(screen.getByRole("button", { name: "Remove Files" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Remove handbook.md" })).toBeNull();
});

// fails if: the Company's name can be edited, or its description no longer saves under the same name
it("editing the Company keeps its name read-only and saves its description", async () => {
  const company = { ...DOCS, name: "Company", audience: "open" as const, canManageContent: true, isCompany: true };
  const { api, saved } = renderEditor(
    {
      [`/api/collections/${DOCS.id}`]: { status: 200, body: company },
      [`PATCH /api/collections/${DOCS.id}`]: { status: 204, body: null },
      [NODES]: NOTION_ROOTS,
      [`/api/library/data-sources/${FILES}/nodes`]: { status: 200, body: { nodes: [], nextCursor: null } },
    },
    DOCS.id,
  );
  const name = await screen.findByRole("textbox", { name: "Name" });
  expect(name).toHaveValue("Company");
  expect(name).toHaveAttribute("readonly");
  expect(name).toHaveAccessibleDescription("The Company keeps its name.");
  fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "For everyone" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(saved).toEqual([DOCS.id]));
  expect(api.bodies).toEqual([{ name: "Company", description: "For everyone" }]);
});

// fails if: the Company's read-only name follows the editor into a new Collection, or a new one loses its name hint
it("after editing the Company, a new Collection's name is editable with its usual hint", async () => {
  const api = fakeApiFetch({
    "/api/library/data-sources": DATA_SOURCES,
    [`/api/collections/${DOCS.id}`]: {
      status: 200,
      body: { ...DOCS, name: "Company", audience: "open", canManageContent: true, isCompany: true },
    },
  });
  const props = {
    client: createApiClient({ fetch: api.fetch }),
    failureText: () => "Could not reach Agora.",
    onSignedOut: () => undefined,
    onCancel: () => undefined,
    onSaved: () => undefined,
  };
  const view = render(<CollectionEditor {...props} collectionId={DOCS.id} />);
  expect(await screen.findByRole("textbox", { name: "Name" })).toHaveAttribute("readonly");
  view.rerender(<CollectionEditor {...props} collectionId={null} />);
  const name = await screen.findByRole("textbox", { name: "Name" });
  await waitFor(() => expect(name).not.toHaveAttribute("readonly"));
  expect(name).toHaveAccessibleDescription("Shown in Library and in the Rooms it is linked to.");
});
