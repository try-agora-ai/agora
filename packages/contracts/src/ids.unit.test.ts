import { expect, it } from "vitest";
import { fromPublicId, toPublicId, UserId, WorkspaceId } from "./ids.ts";

const UUID = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";

// fails if: the database id does not survive the round trip through its public form
it.each([
  { kind: "user", publicId: `user_${UUID}` },
  { kind: "workspace", publicId: `workspace_${UUID}` },
  { kind: "room", publicId: `room_${UUID}` },
] as const)("a $kind id goes out with its prefix and comes back without it", ({ kind, publicId }) => {
  expect(toPublicId(kind, UUID)).toBe(publicId);
  expect(fromPublicId(kind, publicId)).toBe(UUID);
});

// fails if: an id of another kind, or one that is not a UUID, is accepted where a workspace id is expected
it.each([
  { name: "the prefix of another kind", input: `user_${UUID}` },
  { name: "no prefix", input: UUID },
  { name: "a prefix without the UUID", input: "workspace_" },
  { name: "uppercase hex", input: `workspace_${UUID.toUpperCase()}` },
  { name: "text after the UUID", input: `workspace_${UUID}x` },
])("a workspace id with $name is refused", ({ input }) => {
  expect(fromPublicId("workspace", input)).toBeUndefined();
  expect(WorkspaceId.safeParse(input).success).toBe(false);
});

it("the schemas accept the public form of their own kind only", () => {
  expect(UserId.safeParse(`user_${UUID}`).success).toBe(true);
  expect(UserId.safeParse(`workspace_${UUID}`).success).toBe(false);
  expect(WorkspaceId.safeParse(`workspace_${UUID}`).success).toBe(true);
});

// fails if: a Room id converter accepts another entity kind or the bare database form
it.each(["user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4"])(
  "a Room converter rejects %s",
  (input) => {
    expect(fromPublicId("room", input)).toBeUndefined();
  },
);
