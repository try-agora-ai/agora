import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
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

  fireEvent.click(
    within(await screen.findByRole("navigation", { name: "Sidebar" })).getByRole("button", { name: "Library" }),
  );
  const library = within(sidebar()).getByRole("list", { name: "Library" });
  expect(
    within(library)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Agents", "Collections"]);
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

// fails if: a member at the address of a Collection without access learns it exists
it("a member at the address of a Collection without access reads Page not found", async () => {
  renderApp(
    { "/api/me": AS_MEMBER, "/api/rooms": NO_ROOMS, [`/api/collections/${DOCS.id}`]: NOT_FOUND },
    `/library/collections/${DOCS.id}`,
  );

  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
  await waitFor(() =>
    expect(within(sidebar()).getByRole("link", { name: "Collections" })).toHaveAttribute("aria-current", "page"),
  );
});

// fails if: New collection does not open the editor, at its own address
it("an Owner's New collection opens the editor at its address", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
    },
    "/library/collections",
  );

  fireEvent.click(await screen.findByRole("button", { name: "New collection" }));
  expect(await screen.findByRole("heading", { level: 1, name: "New collection" })).toBeVisible();
  expect(window.location.pathname).toBe("/library/collections/new");
});
