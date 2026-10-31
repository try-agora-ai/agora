import type { CollectionResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
      onSignedOut={() => undefined}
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
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));

  await waitFor(() => expect(saved).toEqual([DOCS.id]));
  expect(api.bodies).toEqual([
    { name: "Product docs", items: [{ dataSourceId: NOTION, nodeId: "roadmap" }, { dataSourceId: FILES }] },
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

  fireEvent.click(await screen.findByRole("button", { name: "Create collection" }));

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
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("The Library is unavailable right now.");
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));

  await waitFor(() => expect(saved).toEqual([DOCS.id]));
  expect(api.bodies).toEqual([
    { name: "Product docs", items: [{ dataSourceId: FILES }] },
    { name: "Product docs", items: [{ dataSourceId: FILES }] },
  ]);
});
