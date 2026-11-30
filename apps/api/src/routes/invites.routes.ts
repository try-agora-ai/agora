import {
  AcceptInviteBody,
  fromPublicId,
  InviteBody,
  InviteParam,
  type InvitePreviewResponse,
  type InviteSentResponse,
  InviteTokenBody,
  toPublicId,
  type WorkspaceResponse,
} from "@agora/contracts";
import {
  acceptInviteIntoDefaultRoom,
  type Deps,
  entryAccess,
  type InviteRefusal,
  invitePerson,
  resendInvite,
  revokeInvite,
  viewInvite,
} from "@agora/domain";
import { recordSignUp } from "@agora/telemetry";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { forbidden, toInviteDto } from "./members.routes.ts";

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

/** Why the link cannot be used, for the screen after the login. The text is for people; the web decides by code. */
function refusalProblem(c: Context, refusal: InviteRefusal) {
  switch (refusal.code) {
    case "invite_not_found":
      return problem(c, { status: 404, code: "not_found", title: "This invite link is not valid" });
    case "invite_email_mismatch":
      return problem(c, {
        status: 403,
        code: "invite_email_mismatch",
        title: "This invite was sent to another email address",
        detail: "Sign in with the address that received the invite.",
      });
    case "invite_accepted":
      return problem(c, { status: 409, code: "invite_accepted", title: "This invite was already used" });
    case "invite_revoked":
      return problem(c, {
        status: 410,
        code: "invite_revoked",
        title: "This invite was cancelled",
        detail: "Ask an Owner of the workspace for a new one.",
      });
    case "invite_expired":
      return problem(c, {
        status: 410,
        code: "invite_expired",
        title: "This invite expired",
        detail: "Ask an Owner of the workspace to send it again.",
      });
    case "email_unverified":
      return problem(c, {
        status: 403,
        code: "email_unverified",
        title: "Confirm your email address to join",
        detail: "Your account did not confirm this address. Sign in with the email link to confirm it.",
      });
    case "already_in_workspace":
      return problem(c, { status: 409, code: "already_in_workspace", title: "You already belong to a workspace" });
    case "name_required":
      return problem(c, {
        status: 422,
        code: "name_required",
        title: "Tell us your name to join",
        detail: "Your account has no name. Give the name people will see in the workspace.",
      });
    default:
      return assertNever(refusal);
  }
}

type ManageError = { code: "forbidden" } | { code: "invite_not_found" } | { code: "invite_not_pending" };

function manageProblem(c: Context, error: ManageError) {
  switch (error.code) {
    case "forbidden":
      return forbidden(c);
    case "invite_not_found":
      return problem(c, { status: 404, code: "not_found", title: "Not found" });
    case "invite_not_pending":
      return problem(c, { status: 409, code: "invite_not_pending", title: "This invite was already answered" });
    default:
      return assertNever(error);
  }
}

// The schema already checked the prefix; the conversion cannot fail here.
const inviteIdOf = (param: { inviteId: string }) => fromPublicId("invite", param.inviteId) ?? "";

/**
 * Invites. Creating, resending and revoking are for Owners of the session's workspace; reading and accepting a
 * link are for the signed-in invited person, who is not in the workspace yet.
 */
export const inviteRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps))
    .post("/preview", validate("json", InviteTokenBody), async (c) => {
      const result = await viewInvite(deps, c.get("viewer"), c.req.valid("json").token);
      if (!result.ok) return refusalProblem(c, result.error);
      const body: InvitePreviewResponse = result.value;
      return c.json(body, 200);
    })
    .post("/accept", validate("json", AcceptInviteBody), async (c) => {
      const { token, name } = c.req.valid("json");
      const result = await acceptInviteIntoDefaultRoom(
        { ...deps, logger: c.get("logger") },
        c.get("viewer"),
        token,
        entryAccess,
        name,
      );
      if (!result.ok) return refusalProblem(c, result.error);
      // #1413: a person without a workspace got one by an invite, as by POST /me/join.
      recordSignUp("invite");
      const body: WorkspaceResponse = {
        id: toPublicId("workspace", result.value.id),
        name: result.value.name,
        slug: result.value.slug,
      };
      return c.json(body, 200);
    })
    .post("/", requireWorkspace, validate("json", InviteBody), async (c) => {
      const result = await invitePerson({ ...deps, logger: c.get("logger") }, c.get("auth"), c.req.valid("json"));
      if (!result.ok) {
        switch (result.error.code) {
          case "forbidden":
            return forbidden(c);
          case "already_a_member":
            return problem(c, {
              status: 409,
              code: "already_a_member",
              title: "This person is already in the workspace",
            });
          default:
            return assertNever(result.error);
        }
      }
      const body: InviteSentResponse = { ...result.value, invite: toInviteDto(result.value.invite) };
      return c.json(body, result.value.resent ? 200 : 201);
    })
    .post("/:inviteId/resend", requireWorkspace, validate("param", InviteParam), async (c) => {
      const result = await resendInvite({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        inviteId: inviteIdOf(c.req.valid("param")),
      });
      if (!result.ok) return manageProblem(c, result.error);
      const body: InviteSentResponse = { ...result.value, invite: toInviteDto(result.value.invite), resent: true };
      return c.json(body, 200);
    })
    .post("/:inviteId/revoke", requireWorkspace, validate("param", InviteParam), async (c) => {
      const result = await revokeInvite({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        inviteId: inviteIdOf(c.req.valid("param")),
      });
      if (!result.ok) return manageProblem(c, result.error);
      return c.body(null, 204);
    });
