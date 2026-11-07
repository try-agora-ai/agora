import {
  fromPublicId,
  type GroupListResponse,
  GroupMemberParam,
  GroupNameBody,
  GroupParam,
  type GroupRemovalImpactResponse,
  type GroupResponse,
  toPublicId,
} from "@agora/contracts";
import {
  addGroupMember,
  createGroup,
  type Deps,
  type GroupView,
  listGroups,
  previewGroupRemoval,
  removeGroup,
  removeGroupMember,
  renameGroup,
} from "@agora/domain";
import { recordMemberAccessChanges } from "@agora/telemetry";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const toGroupDto = (group: GroupView): GroupResponse => ({
  id: toPublicId("group", group.id),
  name: group.name,
  createdAt: group.createdAt.toISOString(),
  members: group.members.map((person) => ({ id: toPublicId("user", person.id), name: person.name })),
});

export type GroupError =
  | { code: "forbidden" }
  | { code: "group_not_found" }
  | { code: "group_name_taken" }
  | { code: "person_not_found" };

// ADR-0105, ADR-0107: a member is in the workspace and knows groups exist: 403, not 404, as for its people (#10). A map, not a
// switch: the type requires every code, so there is no branch left for one the domain cannot answer.
const GROUP_PROBLEMS: Record<GroupError["code"], Parameters<typeof problem>[1]> = {
  forbidden: {
    status: 403,
    code: "forbidden",
    title: "Only Owners and Managers can manage the groups of the workspace",
  },
  group_not_found: { status: 404, code: "group_not_found", title: "The group was not found" },
  person_not_found: { status: 404, code: "not_found", title: "Not found" },
  group_name_taken: {
    status: 409,
    code: "group_name_taken",
    title: "The name is taken",
    detail: "name: Another group in this workspace has this name.",
  },
};

export const groupProblem = (c: Context, error: GroupError) => problem(c, GROUP_PROBLEMS[error.code]);

// The schemas already checked the prefixes, so the conversion always answers; the fallback only satisfies the type.
export const groupIdOf = (param: { groupId: string }) => fromPublicId("group", param.groupId) ?? param.groupId;
const userIdOf = (param: { userId: string }) => fromPublicId("user", param.userId) ?? param.userId;

// Stryker disable next-line StringLiteral: Hono joins the mount path "/groups" with "/" and with "" into one route; checked with GET and POST on /groups (200) and /groups/ (404), the same for both
const ROOT = "/";

/** #951: Manage → People → Groups (ADR-0105). */
export const groupRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get(ROOT, async (c) => {
      const result = await listGroups(deps, c.get("auth"));
      if (!result.ok) return groupProblem(c, result.error);
      const body: GroupListResponse = { groups: result.value.map(toGroupDto) };
      return c.json(body, 200);
    })
    .post(ROOT, validate("json", GroupNameBody), async (c) => {
      const result = await createGroup({ ...deps, logger: c.get("logger") }, c.get("auth"), c.req.valid("json"));
      if (!result.ok) return groupProblem(c, result.error);
      return c.json(toGroupDto(result.value), 201);
    })
    .patch("/:groupId", validate("param", GroupParam), validate("json", GroupNameBody), async (c) => {
      const result = await renameGroup({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        groupId: groupIdOf(c.req.valid("param")),
        name: c.req.valid("json").name,
      });
      if (!result.ok) return groupProblem(c, result.error);
      return c.body(null, 204);
    })
    .get("/:groupId/removal-impact", validate("param", GroupParam), async (c) => {
      const result = await previewGroupRemoval(deps, c.get("auth"), groupIdOf(c.req.valid("param")));
      if (!result.ok) return groupProblem(c, result.error);
      const body: GroupRemovalImpactResponse = {
        people: result.value.people.map((person) => ({
          person: { id: toPublicId("user", person.userId), name: person.name },
          collections: person.collections.map((one) => ({ id: toPublicId("collection", one.id), name: one.name })),
          roomCount: person.roomCount,
        })),
        roomCount: result.value.roomCount,
      };
      return c.json(body, 200);
    })
    .delete("/:groupId", validate("param", GroupParam), async (c) => {
      const result = await removeGroup(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        groupIdOf(c.req.valid("param")),
      );
      if (!result.ok) return groupProblem(c, result.error);
      recordMemberAccessChanges({ suspended: result.value.suspended, reinstated: 0 });
      return c.body(null, 204);
    })
    // PUT and DELETE on a person of the group: both idempotent, as adding and taking out again change nothing.
    .put("/:groupId/members/:userId", validate("param", GroupMemberParam), async (c) => {
      const param = c.req.valid("param");
      const result = await addGroupMember({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        groupId: groupIdOf(param),
        userId: userIdOf(param),
      });
      if (!result.ok) return groupProblem(c, result.error);
      recordMemberAccessChanges({ suspended: 0, reinstated: result.value.reinstated });
      return c.body(null, 204);
    })
    .delete("/:groupId/members/:userId", validate("param", GroupMemberParam), async (c) => {
      const param = c.req.valid("param");
      const result = await removeGroupMember({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        groupId: groupIdOf(param),
        userId: userIdOf(param),
      });
      if (!result.ok) return groupProblem(c, result.error);
      recordMemberAccessChanges({ suspended: result.value.suspended, reinstated: 0 });
      return c.body(null, 204);
    });
