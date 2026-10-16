import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { dangerouslyListPeople } from "../../modules/identity/index.ts";
import type { IdentityProvider } from "../../ports/identity-provider.ts";
import { type BetterAuthIdentityOptions, createAuth, identityOver, redirect } from "./better-auth-identity.ts";

// #133: signing in as any person, without Google or Microsoft, so a local machine needs no OAuth client. The API
// builds this identity only with DEV_SIGN_IN=true and NODE_ENV=development; its configuration refuses any other
// combination, and nothing outside this file knows the provider is one for development.

const ENDPOINT = "/direct-sign-in";

/** Opens a session for `userId` and sets its cookie, as the library does at the end of an OAuth login. */
const directSignInPlugin = {
  id: "agora-direct-sign-in",
  endpoints: {
    directSignIn: createAuthEndpoint(ENDPOINT, { method: "POST" }, async (ctx) => {
      const userId: unknown = ctx.body?.userId;
      const user = typeof userId === "string" ? await ctx.context.internalAdapter.findUserById(userId) : null;
      if (!user) return ctx.json({ signedIn: false });
      // The session hooks run here too: the session acts in the person's workspace.
      const session = await ctx.context.internalAdapter.createSession(user.id);
      await setSessionCookie(ctx, { session, user });
      return ctx.json({ signedIn: true });
    }),
  },
} satisfies BetterAuthPlugin;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createDevIdentity(options: BetterAuthIdentityOptions): IdentityProvider {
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
        const body: unknown = await response.json().catch(() => undefined);
        if (!response.ok) throw new Error(`The direct sign-in answered ${response.status}`);
        if (typeof body !== "object" || body === null || !("signedIn" in body) || body.signedIn !== true) return null;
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
        await auth.api.addMember({ body: { userId, organizationId: workspaceId, role } });
      },
    },
  };
}
