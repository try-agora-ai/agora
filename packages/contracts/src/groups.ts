import { z } from "zod";
import { CollectionId, GroupId, UserId } from "./ids.ts";

// #951 (ADR-0105): groups of people of the workspace, which serve only to give access to Collections.

/** The name of a group: one line, unique among the active groups of the workspace in any case. */
const GroupName = z
  .string()
  // Before the trim, which would drop a line break at either end.
  .refine((name) => !/[\r\n\u2028\u2029]/.test(name), { error: "The name cannot contain line breaks." })
  .trim()
  .min(1, { error: "Enter a name for the group." })
  .max(80, { error: "Use at most 80 characters." });

/** Body of `POST /groups` and of `PATCH /groups/:groupId`. */
export const GroupNameBody = z.strictObject({ name: GroupName });

export const GroupParam = z.strictObject({ groupId: GroupId });
export const GroupMemberParam = z.strictObject({ groupId: GroupId, userId: UserId });
export const CollectionGroupParam = z.strictObject({ collectionId: CollectionId, groupId: GroupId });

const Person = z.strictObject({ id: UserId, name: z.string() });

export const GroupResponse = z.strictObject({
  id: GroupId,
  name: z.string(),
  createdAt: z.iso.datetime(),
  /** Its people of the workspace now, by name. */
  members: z.array(Person),
});
export type GroupResponse = z.infer<typeof GroupResponse>;

/** Response of `GET /groups`, for whoever manages groups: the active groups, by name. */
export const GroupListResponse = z.strictObject({ groups: z.array(GroupResponse) });
export type GroupListResponse = z.infer<typeof GroupListResponse>;

/** Response of `GET /groups/:groupId/removal-impact`: who would lose which Collections, and in how many Rooms. */
export const GroupRemovalImpactResponse = z.strictObject({
  people: z.array(
    z.strictObject({
      person: Person,
      collections: z.array(z.strictObject({ id: CollectionId, name: z.string() })),
      /** The Rooms where the person would be suspended. */
      roomCount: z.number().int().nonnegative(),
    }),
  ),
  /** The Rooms where anyone would be suspended, each counted once. */
  roomCount: z.number().int().nonnegative(),
});
export type GroupRemovalImpactResponse = z.infer<typeof GroupRemovalImpactResponse>;

const GroupSummary = z.strictObject({ id: GroupId, name: z.string(), memberCount: z.number().int().nonnegative() });

/** Response of `GET /collections/:collectionId/groups`, for Owners and maintainers: the groups with access and the others. */
export const CollectionGroupsResponse = z.strictObject({
  grants: z.array(
    z.strictObject({
      group: GroupSummary,
      role: z.enum(["reader", "maintainer"]),
      /** `name` is `null` once the person who granted it left the workspace. */
      grantedBy: z.strictObject({ id: UserId, name: z.string().nullable() }),
      grantedAt: z.iso.datetime(),
    }),
  ),
  /** The active groups without access to the Collection, by name. */
  groups: z.array(GroupSummary),
});
export type CollectionGroupsResponse = z.infer<typeof CollectionGroupsResponse>;
