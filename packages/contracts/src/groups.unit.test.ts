import { expect, it } from "vitest";
import {
  CollectionGroupParam,
  CollectionGroupsResponse,
  GroupListResponse,
  GroupMemberParam,
  GroupNameBody,
  GroupParam,
  GroupRemovalImpactResponse,
} from "./groups.ts";
import { ProblemCode } from "./problem.ts";

const group = "group_0199a000-0000-7000-8000-000000000001";
const user = "user_0199a000-0000-7000-8000-000000000002";
const collection = "collection_0199a000-0000-7000-8000-000000000003";
const at = "2026-11-07T10:00:00.000Z";

const firstError = (result: { success: boolean; error?: { issues: Array<{ message: string }> } }) =>
  result.success ? null : (result.error?.issues[0]?.message ?? "");

// fails if: a group's name keeps its spaces, takes a line break, is empty or longer than 80 characters, or the form
// loses the message that says why (#951)
it.each([
  { name: "  Sales team ", expected: "Sales team" },
  { name: "x".repeat(80), expected: "x".repeat(80) },
  { name: "   ", expected: "Enter a name for the group." },
  { name: "x".repeat(81), expected: "Use at most 80 characters." },
  { name: "Sales\nteam", expected: "The name cannot contain line breaks." },
  { name: "Sales team ", expected: "The name cannot contain line breaks." },
])("the group name $name parses to $expected", ({ name, expected }) => {
  const parsed = GroupNameBody.safeParse({ name });
  expect(parsed.success ? parsed.data.name : firstError(parsed)).toBe(expected);
});

// fails if: a route's parameters take an id of another kind, or drop the group's
it("the group's parameters take only ids of their kind", () => {
  expect(GroupParam.safeParse({ groupId: group }).success).toBe(true);
  expect(GroupParam.safeParse({ groupId: user }).success).toBe(false);
  expect(GroupMemberParam.safeParse({ groupId: group, userId: user }).success).toBe(true);
  expect(GroupMemberParam.safeParse({ groupId: group, userId: group }).success).toBe(false);
  expect(CollectionGroupParam.safeParse({ collectionId: collection, groupId: group }).success).toBe(true);
  expect(CollectionGroupParam.safeParse({ collectionId: collection, groupId: collection }).success).toBe(false);
});

// fails if: a response the API sends is refused, or one with a field missing or a role out of the list is taken
it("the responses of groups take what the API sends and refuse what it does not", () => {
  const listed = { groups: [{ id: group, name: "Sales team", createdAt: at, members: [{ id: user, name: "Ada" }] }] };
  expect(GroupListResponse.parse(listed)).toEqual(listed);
  expect(GroupListResponse.safeParse({ groups: [{ id: group, name: "Sales team", members: [] }] }).success).toBe(false);

  const impact = {
    people: [{ person: { id: user, name: "Ada" }, collections: [{ id: collection, name: "Sales" }], roomCount: 2 }],
    roomCount: 1,
  };
  expect(GroupRemovalImpactResponse.parse(impact)).toEqual(impact);
  expect(GroupRemovalImpactResponse.safeParse({ ...impact, roomCount: -1 }).success).toBe(false);

  const summary = { id: group, name: "Sales team", memberCount: 3 };
  const access = {
    grants: [{ group: summary, role: "maintainer", grantedBy: { id: user, name: null }, grantedAt: at }],
    groups: [summary],
  };
  expect(CollectionGroupsResponse.parse(access)).toEqual(access);
  const reader = { ...access, grants: [{ ...access.grants[0], role: "reader" }] };
  expect(CollectionGroupsResponse.parse(reader)).toEqual(reader);
  expect(
    CollectionGroupsResponse.safeParse({ ...access, grants: [{ ...access.grants[0], role: "owner" }] }).success,
  ).toBe(false);
});

// fails if: the API answers a code the closed list does not have (#951)
it("the problem codes of groups are in the closed list", () => {
  expect(["group_not_found", "group_name_taken"].map((code) => ProblemCode.safeParse(code).success)).toEqual([
    true,
    true,
  ]);
});
