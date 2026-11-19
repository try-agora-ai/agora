import { toPublicId } from "@agora/contracts";
import type { Logger } from "../../platform/logger.ts";
import type { IdentitySession, SignInProvider } from "../../ports/identity-provider.ts";

/** The web page that shows the sign-in buttons; an `error` parameter tells it the login did not finish. */
export const SIGN_IN_PAGE = "/sign-in";

export const signInPage = (reason: string) => `${SIGN_IN_PAGE}?error=${encodeURIComponent(reason)}`;

/** What the login flows need from the adapter: the library's handler and the session reader. */
export type LoginFlow = {
  handler: (request: Request) => Promise<Response>;
  baseUrl: string;
  readSession: (headers: Headers) => Promise<IdentitySession | null>;
};

/** How the person signed in, as the login lines say it. */
type LoginMethod = SignInProvider | "email_link";

// ADR-0014: the `error` of a redirect is text anyone can write (the provider's callback takes it from the query),
// so only these codes reach the log; any other is `unrecognized`. They are OAuth's (RFC 6749, 4.1.2.1) and the
// ones Better Auth redirects with.
const KNOWN_REASONS = new Set([
  "access_denied",
  "invalid_request",
  "unauthorized_client",
  "unsupported_response_type",
  "invalid_scope",
  "server_error",
  "temporarily_unavailable",
  "state_mismatch",
  "state_not_found",
  "invalid_code",
  "no_code",
  "oauth_provider_not_found",
  "unable_to_get_user_info",
  "email_not_found",
  "email_not_verified",
  "unable_to_link_account",
  "signup_disabled",
  "internal_server_error",
  "INVALID_TOKEN",
  "new_user_signup_disabled",
  "failed_to_create_user",
  "failed_to_create_session",
]);

// Ids and the reason only: no token, email or cookie goes to the log. `reason` is what a failure counter groups by.
export const loginFailed = (log: Logger, method: LoginMethod, reason: string) =>
  log.warn("login failed", { provider: method, reason });

/** The same request, addressed to the library's route `endpoint`, keeping what identifies the browser. */
export function forward(request: Request, baseUrl: string, endpoint: string, init: { method: string; body?: string }) {
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("content-length");
  return new Request(`${baseUrl}${endpoint}${new URL(request.url).search}`, { ...init, headers });
}

export function redirect(location: string, cookies: string[] = []): Response {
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

/**
 * Logs how the library's answer to the end of a login went, and returns what goes back to the browser. The
 * session the answer opened decides: after a success the redirect goes to returnTo, which the person wrote and
 * may carry an `error` of its own.
 */
export async function finishLogin(
  flow: LoginFlow,
  response: Response,
  method: LoginMethod,
  log: Logger,
  afterSignIn?: (signedIn: IdentitySession) => Promise<void>,
): Promise<Response> {
  if (response.status === 429) {
    loginFailed(log, method, "rate_limited");
    return redirect(signInPage("rate_limited"));
  }
  const signedIn = await flow.readSession(new Headers({ cookie: cookieHeader(response) }));
  if (!signedIn) {
    const error = new URL(response.headers.get("location") ?? "", flow.baseUrl).searchParams.get("error");
    loginFailed(log, method, error === null ? "no_session" : KNOWN_REASONS.has(error) ? error : "unrecognized");
    return response;
  }
  log.info("login succeeded", {
    provider: method,
    userId: toPublicId("user", signedIn.user.id),
    workspaceId: signedIn.activeWorkspaceId && toPublicId("workspace", signedIn.activeWorkspaceId),
  });
  await afterSignIn?.(signedIn);
  return response;
}
