import type { SignInProvider } from "../ports/identity-provider.ts";
import type { makeTestDeps } from "./deps.ts";
import type { FakeAccount, FakeOAuthProviders } from "./fakes/oauth-providers.ts";

/** `name=value` of each cookie a response sets, as a `cookie` request header. */
export const cookiesOf = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

type SignInDeps = Pick<ReturnType<typeof makeTestDeps>, "identity" | "logger" | "webOrigin"> & {
  oauth: FakeOAuthProviders;
};

/**
 * Runs the whole login through the identity port, the provider faked: the person approves at the provider and
 * comes back. Returns the headers of a browser holding the session, on a page of the app: the app's origin goes
 * with them, as a browser sends it with every change the page asks for (ADR-0055).
 */
export async function signIn(deps: SignInDeps, provider: SignInProvider, account: FakeAccount): Promise<Headers> {
  const start = await deps.identity.startSignIn(
    new Request(`http://api.test/auth/sign-in/${provider}`),
    { provider, returnTo: "/" },
    deps.logger,
  );
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
  const code = deps.oauth.approve(provider, account);
  const callback = await deps.identity.finishSignIn(
    new Request(`http://api.test/auth/callback/${provider}?code=${code}&state=${state}`, {
      headers: { cookie: cookiesOf(start) },
    }),
    provider,
    deps.logger,
  );
  const cookie = cookiesOf(callback);
  if (!cookie.includes("session_token")) {
    throw new Error(
      `signIn: the callback opened no session; it answered ${callback.status} to ${callback.headers.get("location")}`,
    );
  }
  return new Headers({ cookie, origin: deps.webOrigin });
}

/**
 * Signs in through the emailed link, as a person without a Google or Microsoft account does: asks the link, opens it
 * from the fake mailbox. Returns the headers of the browser holding the session, as `signIn` does. The link gives no
 * name, so a new account starts without one (#1080).
 */
export async function signInWithEmailLink(
  deps: Pick<ReturnType<typeof makeTestDeps>, "identity" | "logger" | "webOrigin" | "mailer">,
  email: string,
): Promise<Headers> {
  const sent = await deps.identity.sendSignInLink(
    new Request("http://api.test/auth/sign-in/email", { method: "POST", headers: { "x-real-ip": "203.0.113.7" } }),
    { email, returnTo: "/" },
    deps.logger,
  );
  if (!sent.ok) throw new Error(`signInWithEmailLink: ${sent.reason}`);
  const link = new URL(deps.mailer.lastLinkTo(email));
  // The web proxies /api/auth/... to the API's /auth/...
  const opened = await deps.identity.finishEmailSignIn(
    new Request(`http://api.test${link.pathname.replace(/^\/api/, "")}${link.search}`),
    deps.logger,
  );
  const cookie = cookiesOf(opened);
  if (!cookie.includes("session_token")) throw new Error("signInWithEmailLink: the link opened no session");
  return new Headers({ cookie, origin: deps.webOrigin });
}
