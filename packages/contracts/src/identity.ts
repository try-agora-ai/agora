import { z } from "zod";
import { UserId, WorkspaceId } from "./ids.ts";

export const SignInParam = z.strictObject({ provider: z.enum(["google", "microsoft"]) });

/** Where the web goes back to after the login: a path of the web itself, never another site (`//host`). */
const ReturnTo = z
  .string()
  .max(2000)
  .regex(/^\/(?![/\\])/, { error: "returnTo must be a path of the web, starting with a single /" });

export const SignInQuery = z.strictObject({ returnTo: ReturnTo.optional() });

/** An email address as people type it: spaces around and capitals do not make another address. */
export const EmailAddress = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, { error: "Use at most 254 characters for the email address." })
  .pipe(z.email({ error: "Enter a valid email address." }));

/** Body of `POST /auth/sign-in/email`: the address that receives the sign-in link. */
export const EmailSignInBody = z.strictObject({ email: EmailAddress, returnTo: ReturnTo.optional() });

export const WorkspaceRole = z.enum(["owner", "member"]);

export const WorkspaceResponse = z.strictObject({
  id: WorkspaceId,
  name: z.string(),
  slug: z.string(),
});
export type WorkspaceResponse = z.infer<typeof WorkspaceResponse>;

/** Response of `GET /me`. `workspace` is `null` on the first access, before the person creates one. */
export const MeResponse = z.strictObject({
  user: z.strictObject({ id: UserId, name: z.string(), email: z.string() }),
  workspace: WorkspaceResponse.extend({ role: WorkspaceRole }).nullable(),
});
export type MeResponse = z.infer<typeof MeResponse>;

export const CreateWorkspaceBody = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, { error: "Enter a name for the workspace." })
    .max(80, { error: "Use at most 80 characters for the workspace name." }),
});
export type CreateWorkspaceBody = z.infer<typeof CreateWorkspaceBody>;

export const WorkspaceParam = z.strictObject({ workspaceId: WorkspaceId });
