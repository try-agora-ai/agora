import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar, USER, WORKSPACE } from "../testing/render-app.tsx";

const AS_MEMBER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };
const DOCS = {
  id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c1",
  name: "Product docs",
  items: [],
  createdAt: "2026-10-05T10:00:00.000Z",
  canManage: false,
};
const NOT_FOUND = { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } };

// fails if: Library has no way to Collections, or the item does not lead to the list
it("Library lists Agents and Collections, and Collections opens the list at its address", async () => {
  renderApp({
    "/api/me": AS_MEMBER,
    "/api/rooms": NO_ROOMS,
    "/api/agents": { status: 200, body: { agents: [], canCreate: false } },
    "/api/agents/models": { status: 200, body: { models: [] } },
    "/api/collections": { status: 200, body: { collections: [DOCS], canCreate: false } },
  });

  await openSidebarArea("Library");
  const library = within(sidebar()).getByRole("list", { name: "Library" });
  // #425: the tree under Collections lists the Collections the person sees, on any page of Library.
  await within(library).findByRole("link", { name: "Product docs" });
  expect(
    within(library)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Agents", "Routines", "Collections", "Product docs"]);
  fireEvent.click(within(library).getByRole("link", { name: "Collections" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Collections" })).toBeVisible();
  expect(window.location.pathname).toBe("/library/collections");
  expect(await screen.findByRole("listitem", { name: "Product docs" })).toBeInTheDocument();
  expect(within(library).getByRole("link", { name: "Collections" })).toHaveAttribute("aria-current", "page");
});

// fails if: opening a Collection from the list does not lead to its page, at its address
it("a Collection of the list opens its page, and its address opens it again", async () => {
  renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": NO_ROOMS,
      "/api/collections": { status: 200, body: { collections: [DOCS], canCreate: false } },
      [`/api/collections/${DOCS.id}`]: { status: 200, body: DOCS },
    },
    "/library/collections",
  );

  fireEvent.click(await screen.findByRole("button", { name: "Product docs" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Product docs" })).toBeVisible();
  expect(window.location.pathname).toBe(`/library/collections/${DOCS.id}`);
});

// fails if: a Room of a Collection's Used by does not open that Room (#429)
it("a Room of a Collection's Used by opens the Room", async () => {
  const room = { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a4d1", name: "Launch" };
  renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": NO_ROOMS,
      "/api/collections": { status: 200, body: { collections: [DOCS], canCreate: false } },
      [`/api/collections/${DOCS.id}`]: { status: 200, body: DOCS },
      [`/api/collections/${DOCS.id}/agents`]: { status: 200, body: { agents: [], otherAgents: 0 } },
      [`/api/collections/${DOCS.id}/rooms`]: { status: 200, body: { rooms: [room], otherRooms: 0 } },
    },
    `/library/collections/${DOCS.id}`,
  );

  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Used by · 1" }), { button: 0 });
  const rooms = await screen.findByRole("list", { name: "Rooms with this Collection" });
  fireEvent.click(within(rooms).getByRole("link", { name: "Launch" }));
  await waitFor(() => expect(window.location.pathname).toBe(`/rooms/${room.id}`));
});

// fails if: a member at the address of a Collection without access learns it exists
it("a member at the address of a Collection without access reads Page not found", async () => {
  renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": NO_ROOMS,
      "/api/collections": { status: 200, body: { collections: [], canCreate: false } },
      [`/api/collections/${DOCS.id}`]: NOT_FOUND,
    },
    `/library/collections/${DOCS.id}`,
  );

  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
  await waitFor(() =>
    expect(within(sidebar()).getByRole("link", { name: "Collections" })).toHaveAttribute("aria-current", "page"),
  );
});

// fails if: Create Collection does not open the editor, at its own address
it("an Owner's Create Collection opens the editor at its address", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
    },
    "/library/collections",
  );

  fireEvent.click(await screen.findByRole("button", { name: "Create Collection" }));
  expect(await screen.findByRole("heading", { level: 1, name: "New collection" })).toBeVisible();
  expect(window.location.pathname).toBe("/library/collections/new");
});

// fails if: the tree of Library leaves out a Collection the Owner sees, lists what is in one, or does not open it (#425)
it("an Owner's tree lists every Collection, not their content, and opens one", async () => {
  const board = { ...DOCS, id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c2", name: "Board materials" };
  const docs = {
    ...DOCS,
    canManage: true,
    items: [
      {
        dataSourceId: "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a1",
        nodeId: "roadmap",
        title: "Roadmap",
        nodeKind: "notion_page",
      },
    ],
  };
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
      "/api/collections": {
        status: 200,
        body: { collections: [docs, { ...board, canManage: true }], canCreate: true },
      },
      [`/api/collections/${board.id}`]: { status: 200, body: { ...board, canManage: true } },
      [`/api/collections/${board.id}/grants`]: { status: 200, body: { grants: [] } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
    },
    "/library/agents",
  );

  const tree = await within(await screen.findByRole("navigation", { name: "Sidebar" })).findByRole("list", {
    name: "Collections",
  });
  expect(
    within(tree)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Product docs", "Board materials"]);
  expect(within(sidebar()).queryByText("Roadmap")).toBeNull();

  fireEvent.click(within(tree).getByRole("link", { name: "Board materials" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Board materials" })).toBeVisible();
  expect(window.location.pathname).toBe(`/library/collections/${board.id}`);
  expect(within(tree).getByRole("link", { name: "Board materials" })).toHaveAttribute("aria-current", "true");

  fireEvent.click(within(sidebar()).getByRole("button", { name: "Collapse Collections" }));
  expect(within(sidebar()).queryByRole("list", { name: "Collections" })).toBeNull();
  expect(within(sidebar()).getByRole("button", { name: "Expand Collections" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

// fails if: the tree fed by the list of Collections loses their audience and moves an open one to Restricted (#944)
it("on the Collections page, the tree and the list both put Company under Open to everyone", async () => {
  const company = { ...DOCS, id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c3", name: "Company", audience: "open" };
  renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": NO_ROOMS,
      "/api/collections": {
        status: 200,
        body: { collections: [{ ...DOCS, audience: "restricted" }, company], canCreate: false },
      },
    },
    "/library/collections",
  );

  const navigation = within(await screen.findByRole("navigation", { name: "Sidebar" }));
  const open = await navigation.findByRole("list", { name: "Open to everyone" });
  expect(
    within(open)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Company"]);
  expect(
    within(navigation.getByRole("list", { name: "Restricted" }))
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Product docs"]);
  const main = within(screen.getByRole("main"));
  expect(
    within(main.getByRole("list", { name: "Open to everyone" }))
      .getAllByRole("listitem")
      .map((item) => item.getAttribute("aria-label")),
  ).toEqual(["Company"]);
});
