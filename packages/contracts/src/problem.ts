import { z } from "zod";

/** Closed list of API error codes. The web decides by `code`, never by the text. */
export const ProblemCode = z.enum([
  "validation_failed",
  "not_found",
  "internal_error",
  "unauthorized",
  "payload_too_large",
  "bad_request",
  // Signed in, but the session has no workspace yet: the web shows "Create workspace".
  "workspace_required",
  "already_in_workspace",
  // Only Owners manage the people of the workspace (#10).
  "forbidden",
  // The change would leave the workspace without an Owner.
  "last_owner",
  "already_member",
  "invite_not_pending",
  // The invite link cannot be used, and why: the web shows a message for each.
  "invite_email_mismatch",
  "invite_accepted",
  "invite_revoked",
  "invite_expired",
  // The session's address was not confirmed by the provider; the email link confirms it.
  "email_unverified",
]);
export type ProblemCode = z.infer<typeof ProblemCode>;

/** API error body, in the RFC 9457 format (`application/problem+json`). */
export const Problem = z.strictObject({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  code: ProblemCode,
  detail: z.string().optional(),
  requestId: z.string().optional(),
});
export type Problem = z.infer<typeof Problem>;
