import {
  AgentPermissionBody,
  ChangeRoleBody,
  fromPublicId,
  MemberParam,
  type MemberResponse,
  type MembersResponse,
  toPublicId,
} from "@agora/contracts";
import {
  agentReturns,
  changeWorkspaceRole,
  type Deps,
  type InviteView,
  listMembers,
  type MemberView,
  removeFromWorkspace,
  setAgentPermission,
  withAgentLibrary,
} from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const toMemberDto = (member: MemberView): MemberResponse => ({
  userId: toPublicId("user", member.userId),
  name: member.name,
  email: member.email,
  photoVersion: member.photoVersion,
  role: member.role,
  canCreateAgents: member.canCreateAgents,
  allowedToCreateAgents: member.allowedToCreateAgents,
});

export const toInviteDto = (invite: InviteView): MembersResponse["invites"][number] => ({
  id: toPublicId("invite", invite.id),
  email: invite.email,
  status: invite.status,
  expiresAt: invite.expiresAt.toISOString(),
  inviterName: invite.inviterName,
});

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

type MemberError = { code: "forbidden" } | { code: "member_not_found" } | { code: "last_owner" };

/** A member or a Manager is in the workspace and knows the people exist: 403, not 404 (#10, ADR-0107). */
export const forbidden = (c: Context) =>
  problem(c, {
    status: 403,
    code: "forbidden",
    title: "You can't make this change to the people of the workspace",
    detail:
      "Owners and Managers see People, invite and remove members; only Owners change roles or remove an Owner or a Manager.",
  });

function memberProblem(c: Context, error: MemberError) {
  switch (error.code) {
    case "forbidden":
      return forbidden(c);
    case "member_not_found":
      return problem(c, { status: 404, code: "not_found", title: "Not found" });
    case "last_owner":
      return problem(c, {
        status: 409,
        code: "last_owner",
        title: "The workspace needs at least one Owner",
        detail: "Make someone else an Owner first.",
      });
    default:
      return assertNever(error);
  }
}

// The schema already checked the prefix; the conversion cannot fail here.
const userIdOf = (param: { userId: string }) => fromPublicId("user", param.userId) ?? "";

export const memberRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("/", async (c) => {
      const result = await listMembers(withAgentLibrary(deps), c.get("auth"));
      if (!result.ok) return forbidden(c);
      const body: MembersResponse = {
        members: result.value.members.map(toMemberDto),
        invites: result.value.invites.map(toInviteDto),
      };
      return c.json(body, 200);
    })
    .put("/:userId/role", validate("param", MemberParam), validate("json", ChangeRoleBody), async (c) => {
      const result = await changeWorkspaceRole({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        userId: userIdOf(c.req.valid("param")),
        role: c.req.valid("json").role,
      });
      if (!result.ok) return memberProblem(c, result.error);
      return c.json(toMemberDto(result.value), 200);
    })
    .put(
      "/:userId/agent-permission",
      validate("param", MemberParam),
      validate("json", AgentPermissionBody),
      async (c) => {
        const result = await setAgentPermission({ ...withAgentLibrary(deps), logger: c.get("logger") }, c.get("auth"), {
          userId: userIdOf(c.req.valid("param")),
          allowed: c.req.valid("json").allowed,
        });
        if (!result.ok) return memberProblem(c, result.error);
        return c.json(toMemberDto(result.value), 200);
      },
    )
    .delete("/:userId", validate("param", MemberParam), async (c) => {
      const result = await removeFromWorkspace(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        { userId: userIdOf(c.req.valid("param")) },
        agentReturns,
      );
      if (!result.ok) return memberProblem(c, result.error);
      return c.body(null, 204);
    });
