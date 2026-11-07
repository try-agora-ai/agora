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
      onOpenConnections={() => opened.push("connections")}
    />,
  );
  return { api, opened };
}

/** #944: the rows of both sections, open ones first, as the page shows them. */
const names = () =>
  ["Open to everyone", "Restricted"].flatMap((section) => {
    const list = screen.queryByRole("list", { name: section });
    return list === null
      ? []
      : within(list)
          .getAllByRole("listitem")
          .map((item) => item.getAttribute("aria-label"));
  });
const sectionNames = (section: string) =>
  within(screen.getByRole("list", { name: section }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

async function chooseRemove(name: string) {
  fireEvent.pointerDown(await screen.findByRole("button", { name: `Actions for ${name}` }), { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
  return screen.findByRole("alertdialog");
}

// fails if: the page mixes open and restricted Collections, names a section without one, or a search leaves an emptied
// section behind (#944)
it("the list shows open Collections, then restricted ones, each under its own heading", async () => {
  const company = collection("c3", "Company", { audience: "open" });
  const handbook = collection("c4", "Handbook", { audience: "open" });
  renderList({
    "/api/collections": {
      status: 200,
      body: {
        collections: [
          { ...PRODUCT_DOCS, audience: "restricted" },
          company,
          { ...BOARD, audience: "restricted" },
          handbook,
        ],
        canCreate: true,
      },
    },
  });

  expect(await screen.findByRole("heading", { level: 2, name: "Open to everyone" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 2, name: "Restricted" })).toBeVisible();
  expect(sectionNames("Open to everyone")).toEqual(["Company", "Handbook"]);
  expect(sectionNames("Restricted")).toEqual(["Product docs", "Board materials"]);
  expect(screen.getByRole("status")).toHaveTextContent("4 Collections");

  fireEvent.change(screen.getByRole("searchbox", { name: "Search Collections" }), { target: { value: "board" } });
  expect(sectionNames("Restricted")).toEqual(["Board materials"]);
  expect(screen.queryByRole("list", { name: "Open to everyone" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Open to everyone" })).toBeNull();
});

// fails if: Edit in a row's menu opens another Collection than that row's, or nothing (#944 moved rows into sections)
it("Edit in a restricted row's menu opens that Collection's editor", async () => {
  const company = collection("c3", "Company", { audience: "open" });
  const { opened } = renderList({
    "/api/collections": {
      status: 200,
      body: { collections: [company, { ...BOARD, audience: "restricted" }], canCreate: true },
    },
  });

  fireEvent.pointerDown(await screen.findByRole("button", { name: "Actions for Board materials" }), { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  expect(opened).toEqual(["edit collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c2"]);
});

// fails if: a member with only open Collections is shown a Restricted section, or Company is not among the open ones
it("a member with only open Collections sees them without a Restricted section", async () => {
  renderList({
    "/api/collections": {
      status: 200,
      body: {
        collections: [collection("c3", "Company", { audience: "open", canManage: false, peopleWithAccess: null })],
        canCreate: false,
      },
    },
  });

  expect(await screen.findByRole("heading", { level: 2, name: "Open to everyone" })).toBeVisible();
  expect(sectionNames("Open to everyone")).toEqual(["Company"]);
  expect(screen.queryByRole("heading", { name: "Restricted" })).toBeNull();
  expect(screen.queryByRole("list", { name: "Restricted" })).toBeNull();
});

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
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Product docs is in 2 Rooms, so it wasn't removed. Take it out of these Rooms first, then try again.",
  );
  expect(within(dialog).queryByRole("button", { name: "Remove" })).toBeNull();
  // Cancel turned into Close, beside the X.
  expect(within(dialog).getAllByRole("button", { name: "Close" })).toHaveLength(2);
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(names()).toEqual(["Product docs", "Board materials"]);
  expect(api.requests).toContain(`DELETE /api/collections/${PRODUCT_DOCS.id}`);
});

// fails if: a Collection agents know is said to be in Rooms, or the refusal does not count the agents (#754)
it.each([
  {
    counts: { agentCount: 2 },
    text: "Product docs is known by 2 agents, so it wasn't removed. Take it out of what they know first, then try again.",
  },
  {
    counts: { agentCount: 1 },
    text: "Product docs is known by 1 agent, so it wasn't removed. Take it out of what it knows first, then try again.",
  },
  {
    counts: { roomCount: 2, agentCount: 3 },
    text: "Product docs is in 2 Rooms and known by 3 agents, so it wasn't removed. Take it out of the Rooms and of what the agents know first, then try again.",
  },
  {
    counts: { roomCount: 1, agentCount: 1 },
    text: "Product docs is in 1 Room and known by 1 agent, so it wasn't removed. Take it out of the Room and of what the agent knows first, then try again.",
  },
])("removing a Collection agents know says so: $counts", async ({ counts, text }) => {
  renderList({
    "/api/collections": { status: 200, body: { collections: [PRODUCT_DOCS, BOARD], canCreate: true } },
    [`DELETE /api/collections/${PRODUCT_DOCS.id}`]: {
      status: 409,
      body: {
        type: "about:blank",
        title: "The Collection is in use",
        status: 409,
        code: "collection_in_use",
        ...counts,
      },
    },
  });

  const dialog = await chooseRemove("Product docs");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(text);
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
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Product docs is in Rooms, so it wasn't removed. Take it out of these Rooms first, then try again.",
  );
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(names()).toEqual(["Product docs", "Board materials"]);
});

// fails if: the row's name hides its columns from a screen reader, or says more than the Collection's name (#637)
it("a screen reader hears each Collection's row by its name, described by its Connections and columns", async () => {
  renderList({ "/api/collections": { status: 200, body: { collections: [PRODUCT_DOCS, BOARD], canCreate: true } } });

  const row = await screen.findByRole("listitem", { name: "Board materials" });
  const open = within(row).getAllByRole("button")[0];
  expect(open).toHaveAccessibleName("Board materials");
  await waitFor(() =>
    expect(open).toHaveAccessibleDescription(
      "From Google Drive Sources: 1 folder Access: Only Owners Used by: Not used yet",
    ),
  );
});

// fails if: a member gets "New collection" or a row menu, or the screen asks for what only Owners read (#258)
it("a member sees only the Collections the API gives them, without actions", async () => {
  const shared = { ...PRODUCT_DOCS, canManage: false };
  const { api } = renderList({
    "/api/collections": { status: 200, body: { collections: [shared], canCreate: false } },
  });

  await waitFor(() => expect(names()).toEqual(["Product docs"]));
  expect(screen.getByText("2 items")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Create Collection" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
  expect(wasRead(api.requests, "/api/library/data-sources")).toBe(false);
  expect(writes(api.requests)).toEqual([]);
});

// fails if: a member with no Collection is offered to create one, or the list does not say it has none (#423)
it("a member without Collections reads that there are none yet, without Create Collection", async () => {
  renderList({ "/api/collections": { status: 200, body: { collections: [], canCreate: false } } });
  expect(await screen.findByRole("heading", { name: "No Collections yet" })).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("0 Collections");
  expect(screen.queryByRole("button", { name: "Create Collection" })).toBeNull();
});

// fails if: the Owner's row leaves out where the items come from, who has access or the Rooms it is in, or the list
// asks the API once per Collection for them (#285)
it("an Owner's row says where the items come from, who has access and the Rooms, from the list alone", async () => {
  const { api } = renderList({
    "/api/collections": { status: 200, body: { collections: [PRODUCT_DOCS, BOARD], canCreate: true } },
  });

  const docs = await screen.findByRole("listitem", { name: "Product docs" });
  await waitFor(() => expect(docs).toHaveTextContent("From Notion and Google Drive"));
  expect(docs).toHaveTextContent("Sources: 2 items");
  expect(docs).toHaveTextContent("Access: 1 person");
  expect(docs).toHaveTextContent("Used by: 2 Rooms");
  const board = screen.getByRole("listitem", { name: "Board materials" });
  await waitFor(() => expect(board).toHaveTextContent("From Google Drive"));
  expect(board).toHaveTextContent("Sources: 1 folder");
  expect(board).toHaveTextContent("Access: Only Owners");
  expect(board).toHaveTextContent("Used by: Not used yet");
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
  expect(docs).toHaveTextContent("Sources: 2 items");
  expect(docs).toHaveTextContent("Access: Shared with you");
  expect(docs).not.toHaveTextContent(/Room|Used by/);
});

// fails if: a removal the API took leaves the Collection on the list
it("removing a Collection in no Room takes it off the list", async () => {
  renderList({
    "/api/collections": { status: 200, body: { collections: [PRODUCT_DOCS, BOARD], canCreate: true } },
    [`DELETE /api/collections/${BOARD.id}`]: { status: 204, body: null },
  });

  const dialog = await chooseRemove("Board materials");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(names()).toEqual(["Product docs"]);
});

// fails if: the list is not the Library list of #423: no Create Collection for an Owner, no columns, or the search does
// not change the list and its count (#425)
it("an Owner searches the Collections, and the list and its count follow", async () => {
  renderList({
    "/api/collections": { status: 200, body: { collections: [PRODUCT_DOCS, BOARD], canCreate: true } },
  });

  expect(await screen.findByRole("heading", { level: 1, name: "Collections" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Create Collection" })).toBeVisible();
  await waitFor(() => expect(names()).toEqual(["Product docs", "Board materials"]));
  expect(screen.getByRole("status")).toHaveTextContent("2 Collections");

  fireEvent.change(screen.getByRole("searchbox", { name: "Search Collections" }), { target: { value: "board" } });
  expect(names()).toEqual(["Board materials"]);
  expect(screen.getByRole("status")).toHaveTextContent("1 Collection");

  fireEvent.change(screen.getByRole("searchbox", { name: "Search Collections" }), { target: { value: "nothing" } });
  expect(screen.getByRole("heading", { name: "No Collections found" })).toBeInTheDocument();
  expect(screen.getByText("Try a different name or area of work.")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("0 Collections");
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(names()).toEqual(["Product docs", "Board materials"]);
});

// fails if: the list shows nothing while it loads, instead of saying it is loading Collections (#423)
it("the list says it is loading Collections until the API answers", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  renderList({ "/api/collections": held.promise });

  expect(await screen.findByRole("status", { name: "Loading Collections" })).toBeInTheDocument();
  held.resolve({ status: 200, body: { collections: [BOARD], canCreate: true } });
  await waitFor(() => expect(names()).toEqual(["Board materials"]));
});

// #739: the empty list says where a Collection's content comes from; only an Owner, who manages Connections, is led
// there.

// fails if: an Owner with no Collection is not told the content comes from Connections, or is not led to them
it("an Owner without Collections reads that they gather what Connections sync, and Go to Connections leads there", async () => {
  const { opened } = renderList({ "/api/collections": { status: 200, body: { collections: [], canCreate: true } } });

  expect(await screen.findByRole("heading", { name: "No Collections yet" })).toBeInTheDocument();
  expect(
    screen.getByText("A Collection gathers pages, folders and files that Connections sync, for agents to search."),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Go to Connections" }));
  expect(opened).toEqual(["connections"]);
});

// fails if: a member, to whom Connections read "Page not found", is led to them from the empty list
it("a member without Collections reads where they come from, without Go to Connections", async () => {
  renderList({ "/api/collections": { status: 200, body: { collections: [], canCreate: false } } });

  expect(await screen.findByRole("heading", { name: "No Collections yet" })).toBeInTheDocument();
  expect(
    screen.getByText("Collections gather what the workspace's Connections sync. An Owner gives you access to them."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Go to Connections" })).toBeNull();
});
