import { toPublicId } from "@agora/contracts";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { magicLink } from "better-auth/plugins/magic-link";
import { organization } from "better-auth/plugins/organization";
import { dangerouslyFindMembershipOfUser, sendEmail } from "../../modules/identity/index.ts";
import type { Clock } from "../../platform/clock.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { uuidv7 } from "../../platform/ids.ts";
import type { Logger } from "../../platform/logger.ts";
import type { Redis } from "../../platform/redis.ts";
import type { IdentityProvider, IdentitySession, SignInProvider } from "../../ports/identity-provider.ts";
import type { Mailer } from "../../ports/mailer.ts";
import { account, invite, session, user, verification, workspace, workspaceMember } from "../../schema.ts";

// ADR-0020: the only file that knows Better Auth. The rest of the code sees the IdentityProvider port.

type OAuthClient = { clientId: string; clientSecret: string };

export type BetterAuthIdentityOptions = {
  db: Db;
  redis: Redis;
  clock: Clock;
  /** Where the library's own messages go. */
  logger: Logger;
  /** Signs the cookies and encrypts the stored provider tokens. */
  secret: string;
  /**
   * The login routes as the browser and the providers see them: the web origin plus `/api/auth`. The web
   * calls the API on its own origin, so this origin is the web's, and the only one trusted.
   */
  baseUrl: string;
  google: OAuthClient;
  microsoft: OAuthClient;
  /** Sends the sign-in link by email. */
  mailer: Mailer;
};

/** The web page that shows the sign-in buttons; an `error` parameter tells it the login did not finish. */
const SIGN_IN_PAGE = "/sign-in";

// Per client IP. The library's default for /sign-in is 3 in 10 seconds; a minute fits a person retrying.
const LOGIN_RATE_LIMIT = { window: 60, max: 10 };

// The emailed sign-in link works once and for this long; email can take a few minutes to arrive.
const SIGN_IN_LINK_SECONDS = 10 * 60;

/** How the person signed in, as the login lines say it. */
type LoginMethod = SignInProvider | "email_link";

/**
 * The Better Auth instance. `validateSchema` is for the test that compares our tables with the models the
 * library expects; the running API leaves it off (see `advanced.database`).
 */
export function createAuth(options: BetterAuthIdentityOptions, { validateSchema = false } = {}) {
  const webOrigin = new URL(options.baseUrl).origin;
  return betterAuth({
    appName: "Ágora",
    baseURL: options.baseUrl,
    secret: options.secret,
    trustedOrigins: [webOrigin],
    telemetry: { enabled: false },
    logger: {
      // Only the message: the extra arguments can carry request data.
      log: (level, message) => options.logger[level](`better-auth: ${message}`),
    },
    database: drizzleAdapter(options.db, {
      provider: "pg",
      schema: { user, session, account, verification, workspace, workspaceMember, invite },
      transaction: true,
    }),
    socialProviders: {
      google: { ...options.google, prompt: "select_account" },
      // The photo would be fetched from Microsoft Graph and stored inline in user.image; the product shows none.
      microsoft: { ...options.microsoft, tenantId: "common", prompt: "select_account", disableProfilePhoto: true },
    },
    account: { encryptOAuthTokens: true },
    // No cookie cache: the session is read from Postgres on every request, so signing out ends it at once.
    session: { cookieCache: { enabled: false } },
    rateLimit: {
      // The library turns it on only when NODE_ENV is production; the login is limited in every environment.
      enabled: true,
      customRules: {
        "/sign-in/*": LOGIN_RATE_LIMIT,
        "/callback/*": LOGIN_RATE_LIMIT,
        "/magic-link/*": LOGIN_RATE_LIMIT,
      },
      // Counted in Valkey, shared by every API instance; sessions stay in Postgres.
      customStorage: {
        consume: async (key, rule) => {
          const hit = await options.redis.countInWindow(`rate-limit:${key}`, rule.window);
          return hit.count <= rule.max
            ? { allowed: true, retryAfter: null }
            : { allowed: false, retryAfter: hit.secondsLeft || rule.window };
        },
      },
    },
    // An error with no page of its own (a callback without a valid state) lands on the sign-in page.
    onAPIError: { errorURL: `${webOrigin}${SIGN_IN_PAGE}` },
    advanced: {
      cookiePrefix: "agora",
      // The library skips the Origin and CSRF checks when it detects a test run; the tests check what production runs.
      disableOriginCheck: false,
      // ADR-0013: UUID v7 in the database; the prefix is added at the edge.
      database: {
        generateId: () => uuidv7(options.clock.now()),
        // The adapter test runs the check and expects no difference; the API leaves it off, as ADR-0020 decided.
        validateSchema,
      },
      // nginx sets X-Real-IP from the connection; X-Forwarded-For can be written by the client.
      ipAddress: { ipAddressHeaders: ["x-real-ip"] },
    },
    databaseHooks: {
      session: {
        create: {
          // A new session acts in the person's workspace, if they have one: signing in again lands in it.
          before: async (data) => {
            const membership = await dangerouslyFindMembershipOfUser(options.db, data.userId);
            return { data: { ...data, activeOrganizationId: membership?.workspaceId ?? null } };
          },
        },
      },
    },
    plugins: [
      magicLink({
        expiresIn: SIGN_IN_LINK_SECONDS,
        // The verification table keeps the token's hash, not the token.
        storeToken: "hashed",
        sendMagicLink: async ({ email, url }) => {
          await sendEmail(options, {
            kind: "sign_in_link",
            to: email,
            subject: "Your sign-in link for Ágora",
            text: [
              "Open this link to sign in to Ágora:",
              url,
              "",
              "The link works once, for 10 minutes. If you did not ask for it, you can ignore this email.",
            ].join("\n"),
          });
        },
      }),
      organization({
        allowUserToCreateOrganization: true,
        organizationLimit: 1,
        creatorRole: "owner",
        // Glossary names: organization → workspace, member → workspace_member, invitation → invite. The writes
        // to members and invites are our use cases, not the plugin's routes (ADR-0024).
        schema: {
          organization: { modelName: "workspace" },
          member: { modelName: "workspaceMember", fields: { organizationId: "workspaceId" } },
          invitation: {
            modelName: "invite",
            fields: { organizationId: "workspaceId" },
            // ADR-0024: the link's token, as its SHA-256. Never an input of the library's routes.
            additionalFields: { tokenHash: { type: "string", required: true, input: false, returned: false } },
          },
          session: { fields: { activeOrganizationId: "activeWorkspaceId" } },
        },
      }),
    ],
  });
}

/** The same request, addressed to the library's route `endpoint`, keeping what identifies the browser. */
function forward(request: Request, baseUrl: string, endpoint: string, init: { method: string; body?: string }) {
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("content-length");
  return new Request(`${baseUrl}${endpoint}${new URL(request.url).search}`, { ...init, headers });
}

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

/** `name=value` of each cookie the response sets, ready for a `cookie` request header. */
const cookieHeader = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

const isUrlBody = (body: unknown): body is { url: string } =>
  typeof body === "object" && body !== null && "url" in body && typeof body.url === "string";

export function createBetterAuthIdentity(options: BetterAuthIdentityOptions): IdentityProvider {
  const auth = createAuth(options);
  const signInPage = (reason: string) => `${SIGN_IN_PAGE}?error=${encodeURIComponent(reason)}`;
  // Ids and the reason only: no token, email or cookie goes to the log. `reason` is what a failure counter groups by.
  const loginFailed = (log: Logger, provider: LoginMethod, reason: string) =>
    log.warn("login failed", { provider, reason });

  async function readSession(headers: Headers): Promise<IdentitySession | null> {
    const result = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
    if (!result) return null;
    return {
      user: {
        id: result.user.id,
        name: result.user.name,
        email: result.user.email,
        emailVerified: result.user.emailVerified,
      },
      activeWorkspaceId: result.session.activeOrganizationId ?? null,
    };
  }

  return {
    async startSignIn(request, { provider, returnTo }, log) {
      // The library starts the login by POST, guarded by an Origin check. Here it is reached by navigation, which
      // changes nothing on the server but a state cookie; the callback is what checks that state.
      const start = forward(request, options.baseUrl, "/sign-in/social", {
        method: "POST",
        body: JSON.stringify({
          provider,
          callbackURL: returnTo,
          errorCallbackURL: SIGN_IN_PAGE,
          disableRedirect: true,
        }),
      });
      start.headers.set("origin", new URL(options.baseUrl).origin);
      start.headers.set("content-type", "application/json");
      const response = await auth.handler(start);
      const body: unknown = await response.json().catch(() => undefined);
      if (!response.ok || !isUrlBody(body)) {
        const reason = response.status === 429 ? "rate_limited" : "sign_in_failed";
        loginFailed(log, provider, reason);
        return redirect(signInPage(reason));
      }
      return redirect(body.url, response.headers.getSetCookie());
    },

    async finishSignIn(request, provider, log) {
      const response = await auth.handler(
        forward(request, options.baseUrl, `/callback/${provider}`, { method: "GET" }),
      );
      if (response.status === 429) {
        loginFailed(log, provider, "rate_limited");
        return redirect(signInPage("rate_limited"));
      }
      const location = response.headers.get("location") ?? "";
      const error = new URL(location, options.baseUrl).searchParams.get("error");
      const signedIn = error === null ? await readSession(new Headers({ cookie: cookieHeader(response) })) : null;
      if (!signedIn) {
        loginFailed(log, provider, error ?? "no_session");
        return response;
      }
      log.info("login succeeded", {
        provider,
        userId: toPublicId("user", signedIn.user.id),
        workspaceId: signedIn.activeWorkspaceId && toPublicId("workspace", signedIn.activeWorkspaceId),
      });
      return response;
    },

    async signOut(request, log) {
      const ending = await readSession(request.headers);
      const response = await auth.handler(forward(request, options.baseUrl, "/sign-out", { method: "POST" }));
      if (response.ok && ending) {
        log.info("logout", {
          userId: toPublicId("user", ending.user.id),
          workspaceId: ending.activeWorkspaceId && toPublicId("workspace", ending.activeWorkspaceId),
        });
      }
      return response;
    },

    async sendSignInLink(request, { email, returnTo }, log) {
      const start = forward(request, options.baseUrl, "/sign-in/magic-link", {
        method: "POST",
        body: JSON.stringify({
          email,
          // Only used when the address has no account yet; the person can change it later.
          name: email.split("@")[0],
          callbackURL: returnTo,
          newUserCallbackURL: returnTo,
          errorCallbackURL: SIGN_IN_PAGE,
        }),
      });
      start.headers.set("origin", new URL(options.baseUrl).origin);
      start.headers.set("content-type", "application/json");
      const response = await auth.handler(start);
      if (response.status === 429) {
        loginFailed(log, "email_link", "rate_limited");
        return { ok: false, reason: "rate_limited" };
      }
      if (!response.ok) throw new Error(`The identity provider answered ${response.status} to a sign-in link request`);
      return { ok: true };
    },

    async finishEmailSignIn(request, log) {
      const response = await auth.handler(forward(request, options.baseUrl, "/magic-link/verify", { method: "GET" }));
      if (response.status === 429) {
        loginFailed(log, "email_link", "rate_limited");
        return redirect(signInPage("rate_limited"));
      }
      const location = response.headers.get("location") ?? "";
      const error = new URL(location, options.baseUrl).searchParams.get("error");
      const signedIn = error === null ? await readSession(new Headers({ cookie: cookieHeader(response) })) : null;
      if (!signedIn) {
        loginFailed(log, "email_link", error ?? "no_session");
        return response;
      }
      log.info("login succeeded", {
        provider: "email_link",
        userId: toPublicId("user", signedIn.user.id),
        workspaceId: signedIn.activeWorkspaceId && toPublicId("workspace", signedIn.activeWorkspaceId),
      });
      return response;
    },

    readSession,

    async createWorkspace(headers, { name, slug }) {
      // The plugin adds the person as Owner (creatorRole) and makes it the session's active workspace.
      const created = await auth.api.createOrganization({ body: { name, slug }, headers });
      if (!created) throw new Error("Better Auth created no workspace and reported no error");
      return { workspaceId: created.id };
    },
  };
}
