import { expect, it } from "vitest";
import { toCollectionView } from "./collection-view.ts";

const record = {
  id: "people",
  name: "People",
  description: "Policies",
  audience: "open",
  createdAt: new Date("2026-11-05T00:00:00Z"),
  isCompany: false,
};
const items = [{ dataSourceId: "drive", nodeId: "handbook", title: "Handbook", nodeKind: "file" }];

// fails if: the default grants a member management, hides content from an Owner or loses Collection metadata
it.each([
  { role: "owner", canManage: true, canManageContent: true },
  { role: "member", canManage: false, canManageContent: false },
] as const)(
  "a $role's Collection view has explicit management and no implicit maintainer",
  ({ role, canManage, canManageContent }) => {
    expect(toCollectionView(record, items, role)).toEqual({
      id: "people",
      name: "People",
      description: "Policies",
      audience: "open",
      items: [
        { dataSourceId: "drive", nodeId: "handbook", title: "Handbook", nodeKind: "file", inCollectionFolder: false },
      ],
      createdAt: new Date("2026-11-05T00:00:00Z"),
      canManage,
      canManageContent,
      isCompany: false,
      maintainers: [],
    });
  },
);

// fails if: delegated management includes content or the view drops the named maintainers
it("a maintainer manages metadata and access while content stays with the Library Owner", () => {
  expect(toCollectionView(record, [], "member", true, [{ id: "grace", name: "Grace" }])).toEqual({
    ...record,
    items: [],
    canManage: true,
    canManageContent: false,
    maintainers: [{ id: "grace", name: "Grace" }],
  });
});

// fails if: a file of the Collection's own folder is not told apart from the content of Connections (#955)
it("an item in a folder of the workspace's Collections is marked as in the Collection's folder", () => {
  const view = toCollectionView(
    record,
    [...items, { dataSourceId: "folder", nodeId: "file_1", title: "Notes.md", nodeKind: "file" }],
    "owner",
    false,
    [],
    new Set(["folder"]),
  );
  expect(view.items.map((item) => [item.dataSourceId, item.inCollectionFolder])).toEqual([
    ["drive", false],
    ["folder", true],
  ]);
});

// fails if: the view does not tell the screen that a Collection is the Company, whose fixed actions it hides
it("the Company's view says it is the Company", () => {
  expect(toCollectionView({ ...record, isCompany: true }, [], "owner")).toMatchObject({ isCompany: true });
});
