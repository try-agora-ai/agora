import { z } from "zod";
import { UserId, WorkspaceId } from "./ids.ts";

export const SignInParam = z.strictObject({ provider: z.enum(["google", "microsoft"]) });

/**
 * Where the web goes back to after the login: a path of the web itself, never another site. A browser drops tabs
 * and newlines and reads `\` as `/`, so `/\t/host` and `/\host` become `//host`: neither control characters nor
 * backslashes get through, wherever they are.
 */
const ReturnTo = z
  .string()
  .max(2000)
  .refine(isPathOfTheWeb, { error: "returnTo must be a path of the web, starting with a single /" });

function isPathOfTheWeb(value: string) {
  if (!value.startsWith("/") || value.startsWith("//")) return false;
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (char === "\\" || code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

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

/** `GET /auth/sign-in-as/:userId`: signing in as a person without a provider, where the API offers it. */
export const SignInAsParam = z.strictObject({ userId: UserId });

/** Response of `GET /auth/people`: who one can sign in as. The API answers 404 where it does not offer it. */
export const SignInPeopleResponse = z.strictObject({
  people: z.array(
    z.strictObject({ id: UserId, name: z.string(), email: z.string(), workspaceName: z.string().nullable() }),
  ),
});
export type SignInPeopleResponse = z.infer<typeof SignInPeopleResponse>;

// ADR-0107: Owner, Manager and member. An invite always makes a member.
export const WorkspaceRole = z.enum(["owner", "manager", "member"]);

export const WorkspaceResponse = z.strictObject({
  id: WorkspaceId,
  name: z.string(),
  slug: z.string(),
});
export type WorkspaceResponse = z.infer<typeof WorkspaceResponse>;

/** Response of `GET /me`. `workspace` is `null` on the first access, before the person creates one. */
export const MeResponse = z.strictObject({
  user: z.strictObject({ id: UserId, name: z.string(), email: z.string() }),
  workspace: WorkspaceResponse.extend({
    role: WorkspaceRole,
    /** #996: whether Governance lets the person create Skills, which shows Library → Skills. */
    canCreateSkills: z.boolean().default(false),
  }).nullable(),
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
