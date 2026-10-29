import type { CollectionListResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { wasRead, writes } from "@/testing/requests.ts";
import { CollectionList } from "./collection-list.tsx";

const NOTION = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a1";
const DRIVE = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a2";
const DATA_SOURCES = {
  status: 200,
  body: {
    dataSources: [
      { id: NOTION, name: "Notion", kind: "notion" },
      { id: DRIVE, name: "Google Drive", kind: "google_drive" },
    ],
  },
};

type Listed = CollectionListResponse["collections"][number];

const collection = (id: string, name: string, overrides: Partial<Listed> = {}): Listed => ({
  id: `collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4${id}`,
  name,
  items: [
    { dataSourceId: NOTION, nodeId: "roadmap", title: "Roadmap", nodeKind: "notion_page" },
    { dataSourceId: DRIVE, nodeId: "specs", title: "Product specs", nodeKind: "folder" },
  ],
  createdAt: "2026-10-05T10:00:00.000Z",
  canManage: true,
  peopleWithAccess: 1,
  roomCount: 2,
  ...overrides,
});

const PRODUCT_DOCS = collection("c1", "Product docs");
const BOARD = collection("c2", "Board materials", {
  items: [{ dataSourceId: DRIVE, nodeId: "board", title: "Board", nodeKind: "folder" }],
  peopleWithAccess: 0,
  roomCount: 0,
});

function renderList(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch({
    "/api/library/data-sources": DATA_SOURCES,
    ...routes,
  });
  const opened: string[] = [];
  render(
    <CollectionList
      client={createApiClient({ fetch: api.fetch })}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onOpen={(id) => opened.push(`open ${id}`)}
      onNew={() => opened.push("new")}
      onEdit={(id) => opened.push(`edit ${id}`)}
    />,
  );
  return { api, opened };
}

const names = () =>
  within(screen.getByRole("list", { name: "Collections" }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

async function chooseRemove(name: string) {
  fireEvent.pointerDown(await screen.findByRole("button", { name: `Actions for ${name}` }), { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
  return screen.findByRole("alertdialog");
}

// fails if: a Collection linked to Rooms leaves the list, or the refusal does not say in how many Rooms it is (#258)
it("removing a Collection in use shows the number of Rooms and does not remove it", async () => {
  const { api } = renderList({
    "/api/collections": { status: 200, body: { collections: [PRODUCT_DOCS, BOARD], canCreate: true } },
    // #248: the API refuses with `collection_in_use` and the number of Rooms the Collection is linked to.
    [`DELETE /api/collections/${PRODUCT_DOCS.id}`]: {
      status: 409,
      body: {
        type: "about:blank",
        title: "The Collection is in use",
        status: 409,
        code: "collection_in_use",
        detail: "The Collection is linked to 2 Rooms.",
        roomCount: 2,
      },
    },
  });

  const dialog = await chooseRemove("Product docs");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove collection" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Product docs is in 2 Rooms, so it wasn't removed. Take it out of these Rooms first, then try again.",
  );
  expect(within(dialog).queryByRole("button", { name: "Remove collection" })).toBeNull();
  // Cancel turned into Close, beside the X.
  expect(within(dialog).getAllByRole("button", { name: "Close" })).toHaveLength(2);
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(names()).toEqual(["Product docs", "Board materials"]);
  expect(api.requests).toContain(`DELETE /api/collections/${PRODUCT_DOCS.id}`);
});

// fails if: a refusal without `roomCount` (optional in the contract's `Problem`) is not read as the Collection in use
it("removing a Collection in use without the number of Rooms says it is in Rooms", async () => {
  renderList({
    "/api/collections": { status: 200, body: { collections: [PRODUCT_DOCS, BOARD], canCreate: true } },
    [`DELETE /api/collections/${PRODUCT_DOCS.id}`]: {
      status: 409,
      body: { type: "about:blank", title: "The Collection is in use", status: 409, code: "collection_in_use" },
    },
  });

  const dialog = await chooseRemove("Product docs");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove collection" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Product docs is in Rooms, so it wasn't removed. Take it out of these Rooms first, then try again.",
  );
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(names()).toEqual(["Product docs", "Board materials"]);
});

// fails if: a member gets "New collection" or a row menu, or the screen asks for what only Owners read (#258)
it("a member sees only the Collections the API gives them, without actions", async () => {
  const shared = { ...PRODUCT_DOCS, canManage: false };
  const { api } = renderList({
    "/api/collections": { status: 200, body: { collections: [shared], canCreate: false } },
  });

  await waitFor(() => expect(names()).toEqual(["Product docs"]));
  expect(screen.getByText("2 items")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "New collection" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
  expect(wasRead(api.requests, "/api/library/data-sources")).toBe(false);
  expect(writes(api.requests)).toEqual([]);
});

// fails if: a member with no Collection is offered to create one, as an Owner is
it("a member without Collections reads that none was shared, and an Owner is offered New collection", async () => {
  renderList({ "/api/collections": { status: 200, body: { collections: [], canCreate: false } } });
  expect(await screen.findByRole("heading", { name: "No collections shared with you" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "New collection" })).toBeNull();
});

// fails if: the Owner's row leaves out where the items come from, who has access or the Rooms it is in, or the list
// asks the API once per Collection for them (#285)
it("an Owner's row says where the items come from, who has access and the Rooms, from the list alone", async () => {
  const { api } = renderList({
    "/api/collections": { status: 200, body: { collections: [PRODUCT_DOCS, BOARD], canCreate: true } },
  });

  const docs = await screen.findByRole("listitem", { name: "Product docs" });
  await waitFor(() => expect(docs).toHaveTextContent("From Notion and Google Drive · 2 items"));
  expect(docs).toHaveTextContent("1 person has access");
  expect(docs).toHaveTextContent("In 2 Rooms");
  const board = screen.getByRole("listitem", { name: "Board materials" });
  await waitFor(() => expect(board).toHaveTextContent("From Google Drive · 1 folder"));
  expect(board).toHaveTextContent("Only Owners have access");
  expect(board).toHaveTextContent("Not in any Room");
  expect(wasRead(api.requests, `/api/collections/${PRODUCT_DOCS.id}`)).toBe(false);
  expect(wasRead(api.requests, `/api/collections/${BOARD.id}`)).toBe(false);
});

// fails if: a member is shown a number of Rooms, which would count Rooms they are not in (#241)
it("a member's row says where the items come from, without who has access nor the Rooms", async () => {
  renderList({
    "/api/collections": {
      status: 200,
      body: {
        collections: [{ ...PRODUCT_DOCS, canManage: false, peopleWithAccess: null, roomCount: null }],
        canCreate: false,
      },
    },
  });

  const docs = await screen.findByRole("listitem", { name: "Product docs" });
  expect(docs).toHaveTextContent("2 items");
  expect(docs).not.toHaveTextContent(/Room/);
  expect(docs).not.toHaveTextContent(/access/);
});

// fails if: a removal the API took leaves the Collection on the list
it("removing a Collection in no Room takes it off the list", async () => {
  renderList({
    "/api/collections": { status: 200, body: { collections: [PRODUCT_DOCS, BOARD], canCreate: true } },
    [`DELETE /api/collections/${BOARD.id}`]: { status: 204, body: null },
  });

  const dialog = await chooseRemove("Board materials");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove collection" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(names()).toEqual(["Product docs"]);
});
