import { z } from "zod";
import { UserId, WorkspaceId } from "./ids.ts";

export const SignInParam = z.strictObject({ provider: z.enum(["google", "microsoft"]) });

/** Where the web goes back to after the login: a path of the web itself, never another site (`//host`). */
export const SignInQuery = z.strictObject({
  returnTo: z
    .string()
    .max(2000)
    .regex(/^\/(?![/\\])/, { error: "returnTo must be a path of the web, starting with a single /" })
    .optional(),
});

/** `GET /auth/sign-in-as/:userId`: signing in as a person without a provider, where the API offers it. */
export const SignInAsParam = z.strictObject({ userId: UserId });

/** Response of `GET /auth/people`: who one can sign in as. The API answers 404 where it does not offer it. */
export const SignInPeopleResponse = z.strictObject({
  people: z.array(
    z.strictObject({ id: UserId, name: z.string(), email: z.string(), workspaceName: z.string().nullable() }),
  ),
});
export type SignInPeopleResponse = z.infer<typeof SignInPeopleResponse>;

const WorkspaceRole = z.enum(["owner", "member"]);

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
