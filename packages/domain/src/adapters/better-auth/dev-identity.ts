import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { dangerouslyListPeople, dangerouslyRestoreMember } from "../../modules/identity/index.ts";
import type { IdentityProvider } from "../../ports/identity-provider.ts";
import { type BetterAuthIdentityOptions, createAuth, identityOver } from "./better-auth-identity.ts";
import { redirect } from "./login.ts";

// #133: signing in as any person, without Google or Microsoft, so a local machine needs no OAuth client. The API
// builds this identity only with DEV_SIGN_IN=true and NODE_ENV=development; its configuration refuses any other
// combination, and nothing outside this file knows the provider is one for development.

const ENDPOINT = "/direct-sign-in";

/**
 * Opens a session for `userId` and sets its cookie, as the library does at the end of an OAuth login. The status
 * says what happened, so nobody parses a body: 404 for nobody with that id.
 */
const directSignInPlugin = {
  id: "agora-direct-sign-in",
  endpoints: {
    directSignIn: createAuthEndpoint(ENDPOINT, { method: "POST" }, async (ctx) => {
      const userId: unknown = ctx.body?.userId;
      const user = typeof userId === "string" ? await ctx.context.internalAdapter.findUserById(userId) : null;
      if (!user) throw new APIError("NOT_FOUND");
      // The session hooks run here too: the session acts in the person's workspace.
      const session = await ctx.context.internalAdapter.createSession(user.id);
      await setSessionCookie(ctx, { session, user });
      return ctx.json(null);
    }),
  },
} satisfies BetterAuthPlugin;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createDevIdentity(
  options: BetterAuthIdentityOptions,
): IdentityProvider & Required<Pick<IdentityProvider, "directSignIn">> {
  options.logger.warn("development sign-in is on: anyone can sign in as any person");
  const auth = createAuth(options, { plugins: [directSignInPlugin] });
  const webOrigin = new URL(options.baseUrl).origin;

  return {
    ...identityOver(auth, options),
    directSignIn: {
      listPeople: () => dangerouslyListPeople(options.db),

      async signInAs(_request, { userId, returnTo }) {
        // An id that is not a UUID would make Postgres refuse the query; it is nobody.
        if (!UUID.test(userId)) return null;
        const response = await auth.handler(
          new Request(`${options.baseUrl}${ENDPOINT}`, {
            method: "POST",
            // The library checks the origin of a POST; this one is built here, on behalf of the web.
            headers: { origin: webOrigin, "content-type": "application/json" },
            body: JSON.stringify({ userId }),
          }),
        );
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`The direct sign-in answered ${response.status}`);
        return redirect(returnTo, response.headers.getSetCookie());
      },

      async createPerson({ name, email }) {
        const context = await auth.$context;
        const created = await context.internalAdapter.createUser(
          { name, email, emailVerified: true },
          { method: "agora-direct-sign-in" },
        );
        return { userId: created.id };
      },

      async addToWorkspace({ userId, workspaceId, role }) {
        // A person removed from this workspace keeps their row (ADR-0024), which the library would refuse to insert again.
        if (await dangerouslyRestoreMember(options.db, { userId, workspaceId, role })) return;
        await auth.api.addMember({ body: { userId, organizationId: workspaceId, role } });
      },
    },
  };
}
