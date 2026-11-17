import type { Logger } from "../../platform/logger.ts";
import { finishLogin, forward, type LoginFlow, loginFailed, SIGN_IN_PAGE } from "./login.ts";

/** Asks the library to email a sign-in link to `email`; the plugin sends it through the Mailer. */
export async function sendSignInLink(
  flow: LoginFlow,
  request: Request,
  { email, returnTo }: { email: string; returnTo: string },
  log: Logger,
): Promise<{ ok: true } | { ok: false; reason: "rate_limited" }> {
  const start = forward(request, flow.baseUrl, "/sign-in/magic-link", {
    method: "POST",
    body: JSON.stringify({
      email,
      // #1080: no name. An address gives none, and its local part is no one's name; the library stores "" for a new
      // account, and the person gives their name before joining a workspace.
      callbackURL: returnTo,
      newUserCallbackURL: returnTo,
      errorCallbackURL: SIGN_IN_PAGE,
    }),
  });
  start.headers.set("origin", new URL(flow.baseUrl).origin);
  start.headers.set("content-type", "application/json");
  const response = await flow.handler(start);
  if (response.status === 429) {
    loginFailed(log, "email_link", "rate_limited");
    return { ok: false, reason: "rate_limited" };
  }
  if (!response.ok) throw new Error(`The identity provider answered ${response.status} to a sign-in link request`);
  return { ok: true };
}

/** The emailed link, opened: the library checks the token and opens the session. */
export async function finishEmailSignIn(flow: LoginFlow, request: Request, log: Logger): Promise<Response> {
  const response = await flow.handler(forward(request, flow.baseUrl, "/magic-link/verify", { method: "GET" }));
  return finishLogin(flow, response, "email_link", log);
}
