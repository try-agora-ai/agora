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
  // A member of the Room asked for something only its admins do.
  "forbidden",
  // #14: the change would leave the Room without an admin; another member must be promoted first.
  "last_admin",
  "already_a_member",
  "role_unchanged",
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
