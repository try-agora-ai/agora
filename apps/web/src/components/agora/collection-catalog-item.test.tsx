import type { CollectionListResponse } from "@agora/contracts";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { CollectionCatalogItem } from "./collection-catalog-item.tsx";

type Collection = CollectionListResponse["collections"][number];
const docs: Collection = {
  id: "collection_docs",
  name: "Docs",
  items: [],
  createdAt: "2026-10-05T10:00:00Z",
  canManage: true,
  peopleWithAccess: 0,
  roomCount: 0,
};
// fails if: either audience falls back to individual access, or a description is replaced with source names
it.each([
  ["open", "Open to everyone"],
  ["restricted", "Restricted"],
] as const)("shows %s access and the area's description", (audience, text) => {
  render(
    <CollectionCatalogItem
      collection={{ ...docs, audience, description: "Our product knowledge" }}
      dataSources={null}
      onOpen={() => undefined}
      onEdit={() => undefined}
      onRemove={() => undefined}
    />,
  );
  expect(screen.getByRole("button", { name: "Docs" })).toHaveAccessibleDescription(
    `Our product knowledge ${text} Sources: 0 items Access: ${text} Used by: Not used yet`,
  );
});
// fails if: a content manager loses Remove, a maintainer gains it (with the legacy fallback), or the Company offers it
it.each([
  [{ canManage: true }, true],
  [{ canManage: true, canManageContent: true }, true],
  [{ canManage: true, canManageContent: false }, false],
  [{ canManage: true, canManageContent: true, isCompany: true }, false],
  [{ canManage: true, canManageContent: true, isCompany: false }, true],
] as const)("offers removal for %j: %s", async (permissions, removable) => {
  const called: string[] = [];
  render(
    <CollectionCatalogItem
      collection={{ ...docs, ...permissions }}
      dataSources={null}
      onOpen={() => called.push("open")}
      onEdit={() => called.push("edit")}
      onRemove={() => called.push("remove")}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Docs" }));
  expect(called).toEqual(["open"]);
  fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Docs" }), { button: 0 });
  expect(await screen.findByRole("menuitem", { name: "Edit" })).toBeVisible();
  if (removable) {
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(called).toEqual(["open", "remove"]);
  } else expect(screen.queryByRole("menuitem", { name: "Remove" })).toBeNull();
});
// fails if: a reader gains actions or legacy access and source fallback disappear
it("keeps a reader's legacy row shared and without actions", () => {
  render(
    <CollectionCatalogItem
      collection={{ ...docs, canManage: false, peopleWithAccess: null, roomCount: null }}
      dataSources={null}
      onOpen={() => undefined}
      onEdit={() => undefined}
      onRemove={() => undefined}
    />,
  );
  expect(screen.queryByRole("button", { name: "Actions for Docs" })).toBeNull();
  expect(screen.getByRole("button", { name: "Docs" })).toHaveAccessibleDescription(
    "Content from your Connections Sources: 0 items Access: Shared with you",
  );
});

// fails if: the Collection list drops its maintainers from the visible row and accessible summary
it("names the people maintaining a Collection in its list row", () => {
  render(
    <CollectionCatalogItem
      collection={{
        ...docs,
        audience: "open",
        description: "Our product knowledge",
        maintainers: [
          { id: "user_bruno", name: "Bruno Costa" },
          { id: "user_gabriela", name: "Gabriela Melo" },
        ],
      }}
      dataSources={null}
      onOpen={() => undefined}
      onEdit={() => undefined}
      onRemove={() => undefined}
    />,
  );
  expect(screen.getByText("Open to everyone · Maintained by Bruno Costa, Gabriela Melo")).toBeVisible();
  expect(screen.getByRole("button", { name: "Docs" })).toHaveAccessibleDescription(
    "Our product knowledge Open to everyone · Maintained by Bruno Costa, Gabriela Melo Sources: 0 items Access: Open to everyone Used by: Not used yet",
  );
});

// fails if: the Company does not read as the whole company's, or a restricted row does not say for whom (#1409)
it.each([
  [{ audience: "open", isCompany: true, peopleWithAccess: 0 }, "Whole company", "Whole company"],
  [{ audience: "restricted", peopleWithAccess: 4 }, "Restricted", "Restricted · 4 people"],
  [{ audience: "restricted", peopleWithAccess: 1 }, "Restricted", "Restricted · 1 person"],
  [{ audience: "restricted", peopleWithAccess: null }, "Restricted", "Restricted"],
] as const)("tells who reads %o", (change, metadata, access) => {
  render(
    <CollectionCatalogItem
      collection={{ ...docs, ...change, description: "Our product knowledge" }}
      dataSources={null}
      onOpen={() => undefined}
      onEdit={() => undefined}
      onRemove={() => undefined}
    />,
  );
  expect(screen.getByRole("button", { name: "Docs" })).toHaveAccessibleDescription(
    `Our product knowledge ${metadata} Sources: 0 items Access: ${access} Used by: Not used yet`,
  );
});
