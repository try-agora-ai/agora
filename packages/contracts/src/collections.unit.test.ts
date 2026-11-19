import { expect, it } from "vitest";
import {
  ChangeCollectionAudienceBody,
  CollectionAudienceImpactResponse,
  CollectionFileParam,
  CollectionGrantBody,
  CollectionGrantListResponse,
  CollectionPeopleResponse,
  CollectionResponse,
  CollectionRoomsResponse,
  CreateCollectionBody,
  ProblemCode,
  RenameCollectionBody,
  RoomCollectionListResponse,
} from "./index.ts";

const drive = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";

// fails if: a name with a line break or only spaces passes, or the name is not trimmed (#245)
it.each([
  { name: "  Sales playbook  ", expected: "Sales playbook" },
  { name: "Sales\nplaybook", expected: undefined },
  { name: "   ", expected: undefined },
  { name: "x".repeat(81), expected: undefined },
])("the Collection name $name gives $expected", ({ name, expected }) => {
  const parsed = CreateCollectionBody.safeParse({ name, items: [] });
  expect(parsed.success ? parsed.data.name : undefined).toBe(expected);
});

// fails if: a whole data source (no node) is refused, an id of another kind passes, or more than 100 items do
it("an item is a data source with or without a node, and a Collection takes at most 100 items", () => {
  const ok = (items: unknown[]) => CreateCollectionBody.safeParse({ name: "Sales", items }).success;

  expect(ok([{ dataSourceId: drive }, { dataSourceId: drive, nodeId: "folder-sales" }])).toBe(true);
  expect(ok([{ dataSourceId: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4" }])).toBe(false);
  expect(ok([{ dataSourceId: drive, nodeId: "" }])).toBe(false);
  expect(ok(Array.from({ length: 101 }, () => ({ dataSourceId: drive })))).toBe(false);
});

// fails if: a Collection's Used by takes a Room without its public id or name, a negative count, or more than both
it("Used by of a Collection takes the Rooms by public id and name and a count of the others, and nothing else", () => {
  const launch = { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a7c1", name: "Launch" };
  const ok = (body: unknown) => CollectionRoomsResponse.safeParse(body).success;
  expect(ok({ rooms: [launch], otherRooms: 2 })).toBe(true);
  expect(ok({ rooms: [], otherRooms: 0 })).toBe(true);
  expect(ok({ rooms: [{ id: launch.id }], otherRooms: 0 })).toBe(false);
  expect(ok({ rooms: [{ ...launch, id: "0199e5c2-7f3a-7b4c-8d5e-6f708192a7c1" }], otherRooms: 0 })).toBe(false);
  expect(ok({ rooms: [], otherRooms: -1 })).toBe(false);
  expect(ok({ rooms: [] })).toBe(false);
  expect(ok({ rooms: [], otherRooms: 0, agents: [] })).toBe(false);
});

// fails if: validating a legacy request adds audience or description before the client sends it
it.each([
  { input: { name: " Docs ", items: [] }, expected: { name: "Docs", items: [] } },
  { input: { name: "Docs", items: [], audience: "open" }, expected: { name: "Docs", items: [], audience: "open" } },
  {
    input: { name: "Docs", items: [], description: " Notes " },
    expected: { name: "Docs", items: [], description: "Notes" },
  },
])("creation preserves only the supplied optional fields: $input", ({ input, expected }) => {
  expect(CreateCollectionBody.parse(input)).toEqual(expected);
});

// fails if: optional metadata rejects valid explicit choices or accepts invalid values or oversized descriptions
it("creation still validates explicit audience and description without injecting them", () => {
  expect(CreateCollectionBody.parse({ name: "Docs", items: [], audience: "restricted", description: "" })).toEqual({
    name: "Docs",
    items: [],
    audience: "restricted",
    description: "",
  });
  expect(CreateCollectionBody.parse({ name: "Docs", items: [], audience: "open", description: " Notes " })).toEqual({
    name: "Docs",
    items: [],
    audience: "open",
    description: "Notes",
  });
  expect(CreateCollectionBody.safeParse({ name: "Docs", items: [], audience: "workspace" }).success).toBe(false);
  expect(CreateCollectionBody.safeParse({ name: "Docs", items: [], audience: null }).success).toBe(false);
  expect(CreateCollectionBody.safeParse({ name: "Docs", items: [], description: null }).success).toBe(false);
  expect(CreateCollectionBody.safeParse({ name: "Docs", items: [], description: "x".repeat(2000) }).success).toBe(true);
  expect(CreateCollectionBody.safeParse({ name: "Docs", items: [], description: "x".repeat(2001) }).success).toBe(
    false,
  );
});

const user = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ana" };
const collection = {
  id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c4",
  name: "Docs",
  items: [],
  createdAt: "2026-10-05T10:00:00.000Z",
  canManage: true,
};
const grant = { person: user, grantedBy: { ...user, name: null }, grantedAt: "2026-10-05T10:00:00.000Z" };

// fails if: rename accepts an empty object, loses a field, skips trimming or changes the description limit
it("renaming keeps its required name and validates optional description without a default", () => {
  expect(RenameCollectionBody.parse({ name: " Docs " })).toEqual({ name: "Docs" });
  expect(RenameCollectionBody.parse({ name: "Docs", description: " Notes " })).toEqual({
    name: "Docs",
    description: "Notes",
  });
  expect(RenameCollectionBody.parse({ name: "Docs", description: "" })).toEqual({ name: "Docs", description: "" });
  expect(RenameCollectionBody.safeParse({ name: "Docs", description: "x".repeat(2000) }).success).toBe(true);
  expect(RenameCollectionBody.safeParse({ name: "Docs", description: "x".repeat(2001) }).success).toBe(false);
  expect(RenameCollectionBody.safeParse({}).success).toBe(false);
  expect(RenameCollectionBody.safeParse({ name: "Docs", audience: "open" }).success).toBe(false);
  expect(RenameCollectionBody.safeParse({ name: "Docs", description: null }).success).toBe(false);
  expect(RenameCollectionBody.safeParse({ name: "Docs", description: 1 }).success).toBe(false);
});

// fails if: the human-facing field messages or their field paths disappear during validation
it.each([
  [" ", "Enter a name for the Collection."],
  ["Docs\nnotes", "The name cannot contain line breaks."],
  ["x".repeat(81), "Use at most 80 characters."],
])("renaming the invalid name %s explains %s", (name, message) => {
  const parsed = RenameCollectionBody.safeParse({ name });
  expect(
    parsed.success ? [] : parsed.error.issues.map((issue) => ({ path: issue.path, message: issue.message })),
  ).toEqual([{ path: ["name"], message }]);
});

// fails if: either grant role is removed, replaced with an empty string or stripped from the request/response
it.each(["reader", "maintainer"] as const)(
  "the %s role is accepted and preserved in grant bodies and lists",
  (role) => {
    expect(CollectionGrantBody.parse({ role })).toEqual({ role });
    expect(CollectionGrantListResponse.parse({ grants: [{ ...grant, role }] })).toEqual({
      grants: [{ ...grant, role }],
    });
  },
);

// fails if: Collection roles accidentally accept workspace roles, missing roles, null or arbitrary values
it.each(["", "owner", "member", "admin", null, 1])("the invalid grant role %j is refused", (role) => {
  expect(CollectionGrantBody.safeParse({ role }).success).toBe(false);
  expect(CollectionGrantListResponse.safeParse({ grants: [{ ...grant, role }] }).success).toBe(false);
});

// fails if: required grant fields are lost, an unknown field passes, or the legacy list receives an injected role
it("grant requests and list records stay strict while legacy grants remain readable", () => {
  expect(CollectionGrantBody.safeParse({}).success).toBe(false);
  expect(CollectionGrantBody.safeParse({ role: "reader", scope: "workspace" }).success).toBe(false);
  expect(CollectionGrantListResponse.parse({ grants: [] })).toEqual({ grants: [] });
  expect(CollectionGrantListResponse.parse({ grants: [grant] })).toEqual({ grants: [grant] });
  expect(CollectionGrantListResponse.safeParse({}).success).toBe(false);
  expect(CollectionGrantListResponse.safeParse({ grants: [{}] }).success).toBe(false);
  expect(CollectionGrantListResponse.safeParse({ grants: [{ ...grant, extra: true }] }).success).toBe(false);
  expect(CollectionGrantListResponse.safeParse({ grants: [grant], extra: true }).success).toBe(false);
  expect(
    CollectionGrantListResponse.safeParse({ grants: [{ ...grant, person: { ...user, role: "reader" } }] }).success,
  ).toBe(false);
  expect(
    CollectionGrantListResponse.safeParse({ grants: [{ person: user, grantedAt: grant.grantedAt }] }).success,
  ).toBe(false);
  expect(CollectionGrantListResponse.safeParse({ grants: [{ ...grant, grantedAt: "yesterday" }] }).success).toBe(false);
});

// fails if: a grant refusal stops naming its role field and the supported choices
it("an invalid grant role reports its field and allowed values", () => {
  const parsed = CollectionGrantBody.safeParse({ role: "owner" });
  expect(
    parsed.success ? [] : parsed.error.issues.map((issue) => ({ path: issue.path, message: issue.message })),
  ).toEqual([{ path: ["role"], message: 'Invalid option: expected one of "reader"|"maintainer"' }]);
});

// fails if: either audience is lost, or metadata and maintainer identities are stripped from a Collection response
it.each(["open", "restricted"] as const)(
  "a Collection response preserves %s audience and its maintainers",
  (audience) => {
    const body = {
      ...collection,
      audience,
      description: "Area knowledge",
      canManageContent: false,
      maintainers: [user],
    };
    expect(CollectionResponse.parse(body)).toEqual(body);
  },
);

// fails if: legacy optional response fields become required or the maintainer object stops requiring a public user id/name
it("Collection response metadata stays optional but strict when supplied", () => {
  expect(CollectionResponse.parse(collection)).toEqual(collection);
  expect(CollectionResponse.parse({ ...collection, description: "", canManageContent: true, maintainers: [] })).toEqual(
    { ...collection, description: "", canManageContent: true, maintainers: [] },
  );
  for (const metadata of [
    { audience: "" },
    { audience: "workspace" },
    { audience: null },
    { description: null },
    { canManageContent: "yes" },
    { maintainers: null },
    { maintainers: [{}] },
    { maintainers: [{ id: collection.id, name: "Ana" }] },
    { maintainers: [{ id: user.id, name: null }] },
    { maintainers: [{ ...user, extra: true }] },
    { extra: true },
  ])
    expect(CollectionResponse.safeParse({ ...collection, ...metadata }).success).toBe(false);
});

// fails if: scoped candidates lose required member fields, accept grants' roles or permit invites and other extra fields;
// or lose the photo version every person carries (ADR-0137), which an API from before it leaves out
it.each(["owner", "member"] as const)("scoped candidates preserve the %s workspace role and fields", (role) => {
  const person = {
    userId: user.id,
    name: user.name,
    email: "ana@acme.test",
    role,
    canCreateAgents: role === "owner",
    allowedToCreateAgents: role === "owner",
  };
  expect(CollectionPeopleResponse.parse({ people: [person] })).toEqual({ people: [{ ...person, photoVersion: null }] });
  expect(CollectionPeopleResponse.parse({ people: [{ ...person, photoVersion: "7" }] })).toEqual({
    people: [{ ...person, photoVersion: "7" }],
  });
  expect(CollectionPeopleResponse.safeParse({ people: [{ ...person, photoVersion: 7 }] }).success).toBe(false);
  expect(CollectionPeopleResponse.parse({ people: [] })).toEqual({ people: [] });
  expect(CollectionPeopleResponse.safeParse({}).success).toBe(false);
  expect(CollectionPeopleResponse.safeParse({ people: null }).success).toBe(false);
  expect(CollectionPeopleResponse.safeParse({ people: [{}] }).success).toBe(false);
  expect(CollectionPeopleResponse.safeParse({ people: [{ ...person, role: "maintainer" }] }).success).toBe(false);
  expect(CollectionPeopleResponse.safeParse({ people: [{ ...person, userId: collection.id }] }).success).toBe(false);
  expect(CollectionPeopleResponse.safeParse({ people: [{ ...person, extra: true }] }).success).toBe(false);
  expect(CollectionPeopleResponse.safeParse({ people: [person], invites: [] }).success).toBe(false);
});

// fails if: restricting is accepted without saying who keeps and who loses access, opening carries lists, or an id of
// another kind passes (ADR-0104)
it("an audience change opens with nothing else, or restricts naming who keeps and who loses access", () => {
  const grace = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5";
  const ok = (body: unknown) => ChangeCollectionAudienceBody.safeParse(body).success;
  expect(ok({ audience: "open" })).toBe(true);
  expect(ok({ audience: "restricted", keepUserIds: [grace], removeUserIds: [] })).toBe(true);
  expect(ok({ audience: "restricted" })).toBe(false);
  expect(ok({ audience: "restricted", keepUserIds: [], removeUserIds: [drive] })).toBe(false);
  expect(ok({ audience: "open", keepUserIds: [], removeUserIds: [] })).toBe(false);
  expect(ok({ audience: "everyone" })).toBe(false);
  expect(ProblemCode.parse("audience_impact_changed")).toBe("audience_impact_changed");
});

// fails if: the impact of restricting takes a Room or an agent without its public id, or a negative count of others
it("the impact of restricting names people, their Rooms and a count of the others, and the agents", () => {
  const person = {
    id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5",
    name: "Grace",
    rooms: [{ id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a7c1", name: "Launch" }],
    otherRooms: 1,
  };
  const iris = { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a7c2", name: "Iris" };
  const ok = (body: unknown) => CollectionAudienceImpactResponse.safeParse(body).success;
  expect(ok({ people: [person], agents: [iris] })).toBe(true);
  expect(ok({ people: [{ ...person, otherRooms: -1 }], agents: [] })).toBe(false);
  expect(ok({ people: [], agents: [{ ...iris, id: person.rooms[0]?.id }] })).toBe(false);
});

const room = {
  id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c1",
  name: "People",
  linkedBy: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a4b1",
  linkedAt: "2026-11-07T10:00:00.000Z",
};

// fails if: a kind of Connection, the Collection's own folder among them, is refused, an unknown one passes, or an
// answer without the kinds reads as anything but none (#285, #955)
it("the kinds of Connection of a Room's Collections are Notion, Google Drive, Files and Collection files", () => {
  const kinds = ["notion", "google_drive", "files", "collection_folder"];
  const parsed = RoomCollectionListResponse.parse({ collections: [{ ...room, connectionKinds: kinds }] });
  expect(parsed.collections[0]?.connectionKinds).toEqual(kinds);
  expect(RoomCollectionListResponse.parse({ collections: [room] }).collections[0]?.connectionKinds).toEqual([]);
  expect(
    RoomCollectionListResponse.safeParse({ collections: [{ ...room, connectionKinds: ["upload"] }] }).success,
  ).toBe(false);
});

// fails if: the file of a Collection's folder is named by anything but a Collection and a file id (#955)
it("a file of a Collection's folder is named by the Collection and the file's public id", () => {
  const param = { collectionId: room.id, fileId: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a4f1" };
  expect(CollectionFileParam.parse(param)).toEqual(param);
  expect(CollectionFileParam.safeParse({ collectionId: room.id }).success).toBe(false);
  expect(CollectionFileParam.safeParse({ ...param, fileId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a4f1" }).success).toBe(
    false,
  );
});

// fails if: a Collection answer loses whether it is the Company, or the Company's refusal leaves the problem codes
it("a Collection says whether it is the Company, and the Company's refusal has its own code", () => {
  const company = CollectionResponse.parse({
    id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
    name: "Company",
    items: [],
    createdAt: "2026-11-07T00:00:00.000Z",
    canManage: true,
    isCompany: true,
  });
  expect(company.isCompany).toBe(true);
  expect(ProblemCode.parse("company_collection_fixed")).toBe("company_collection_fixed");
});
