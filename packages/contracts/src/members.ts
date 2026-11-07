import { z } from "zod";
import { EmailAddress, WorkspaceRole } from "./identity.ts";
import { InviteId, UserId } from "./ids.ts";

// Members (#10): the people of the workspace and the invites, managed by Owners and Managers (ADR-0107).

export const MemberParam = z.strictObject({ userId: UserId });
export const InviteParam = z.strictObject({ inviteId: InviteId });

export const MemberResponse = z.strictObject({
  userId: UserId,
  name: z.string(),
  email: z.string(),
  role: WorkspaceRole,
  /** Owners always; a member when an Owner allowed it ("Allow creating agents"). */
  canCreateAgents: z.boolean(),
});
export type MemberResponse = z.infer<typeof MemberResponse>;

const InviteResponse = z.strictObject({
  id: InviteId,
  email: z.string(),
  /** `expired`: the 7 days passed without an answer; an Owner can resend it. */
  status: z.enum(["pending", "expired"]),
  expiresAt: z.iso.datetime(),
  inviterName: z.string(),
});

/**
 * Response of `GET /members`, only for Owners and Managers. A person alone is the response of
 * `PUT /members/:userId/…`.
 */
export const MembersResponse = z.strictObject({
  members: z.array(MemberResponse),
  invites: z.array(InviteResponse),
});
export type MembersResponse = z.infer<typeof MembersResponse>;

export const ChangeRoleBody = z.strictObject({ role: WorkspaceRole });
export const AgentPermissionBody = z.strictObject({ allowed: z.boolean() });

export const InviteBody = z.strictObject({ email: EmailAddress });

/**
 * Response of `POST /invites` (201 when created, 200 when a pending invite of the address was renewed) and of
 * `POST /invites/:inviteId/resend`. `emailSent` is false when the email did not go out (no provider, or the
 * provider refused it); `link` is then the invite link, for the Owner to share another way, and `null` otherwise.
 */
export const InviteSentResponse = z.strictObject({
  invite: InviteResponse,
  resent: z.boolean(),
  emailSent: z.boolean(),
  link: z.url().nullable(),
});
export type InviteSentResponse = z.infer<typeof InviteSentResponse>;

/** The token from the invite link, read by the web from the fragment (`/invite#token=…`). */
export const InviteTokenBody = z.strictObject({ token: z.string().min(1).max(200) });

/** Response of `POST /invites/preview`: what the screen with "Join workspace" shows. */
export const InvitePreviewResponse = z.strictObject({ workspaceName: z.string(), inviterName: z.string() });
export type InvitePreviewResponse = z.infer<typeof InvitePreviewResponse>;
