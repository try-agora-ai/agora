import { MeResponse, Problem } from "@agora/contracts";
import { cookiesOf, makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

const ada = { subject: "google-ada", email: "ada@example.com", name: "Ada Lovelace" };

/** The browser's side of the login, through the API routes: start, approve at the provider, come back. */
async function signInThroughRoutes(
  app: ReturnType<typeof createApp>,
  deps: ReturnType<typeof makeTestDeps>,
  provider: "google" | "microsoft",
  returnTo: string,
) {
  const start = await app.request(`/auth/sign-in/${provider}?returnTo=${encodeURIComponent(returnTo)}`);
  expect(start.status).toBe(302);
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");
  const code = deps.oauth.approve(provider, ada);
  return app.request(`/auth/callback/${provider}?code=${code}&state=${state}`, {
    headers: { cookie: cookiesOf(start) },
  });
}

// fails if: a login through the routes does not open a session, or does not go back to the page asked for
it.each(["google", "microsoft"] as const)(
  "signing in with %s through the routes returns to the page and opens a session",
  async (provider) => {
    const deps = makeTestDeps();
    const app = createApp(deps);

    const callback = await signInThroughRoutes(app, deps, provider, "/rooms?tab=open");

    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/rooms?tab=open");
    const me = await expectJson(
      await app.request("/me", { headers: { cookie: cookiesOf(callback) } }),
      200,
      MeResponse,
    );
    expect(me).toEqual({
      user: {
        id: expect.stringMatching(/^user_[0-9a-f-]{36}$/),
        name: "Ada Lovelace",
        email: "ada@example.com",
        photoVersion: null,
      },
      workspace: null,
      // #1074: the test deps open sign-up. #1413 (ADR-0173): it asks for a confirmed address, and a personal Microsoft
      // account's ID token carries no `email_verified`.
      signUp: { status: provider === "google" ? "allowed" : "email_unverified", waitlisted: false, invitedTo: [] },
    });
    expect(deps.logger.lines).toContainEqual(
      expect.objectContaining({
        level: "info",
        msg: "login succeeded",
        provider,
        userId: me.user.id,
        workspaceId: null,
      }),
    );
  },
);

// fails if: the log of a login carries the email, a token or the cookie
it("the login and logout log lines carry ids, never the email, a token or the cookie", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const callback = await signInThroughRoutes(app, deps, "google", "/");
  const cookie = cookiesOf(callback);

  await app.request("/auth/sign-out", { method: "POST", headers: { cookie, origin: "http://web.test" } });

  const logged = JSON.stringify(deps.logger.lines);
  const token = cookie.split("session_token=")[1]?.split(";")[0] ?? "missing";
  expect(logged).not.toContain("ada@example.com");
  expect(logged).not.toContain(token);
  expect(logged).not.toContain("access-code");
});

// fails if: signing out through the route leaves the old cookie working
it("POST /auth/sign-out ends the session: the old cookie gets 401 from GET /me", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const cookie = cookiesOf(await signInThroughRoutes(app, deps, "google", "/"));

  const out = await app.request("/auth/sign-out", { method: "POST", headers: { cookie, origin: "http://web.test" } });

  expect(out.status).toBe(200);
  expect((await expectJson(await app.request("/me", { headers: { cookie } }), 401, Problem)).code).toBe("unauthorized");
});

// fails if: a refusal of the login library reaches the browser in the library's own format (ADR-0011)
it("POST /auth/sign-out from another origin is refused as a Problem with the requestId", async () => {
  const app = createApp(makeTestDeps());

  const res = await app.request("/auth/sign-out", {
    method: "POST",
    headers: { cookie: "agora.session_token=forged.signature", origin: "https://evil.test" },
  });

  expect(res.headers.get("content-type")).toBe("application/problem+json");
  const body = await expectJson(res, 403, Problem);
  expect(body).toEqual({
    type: "about:blank",
    title: "Request from an untrusted origin",
    status: 403,
    code: "bad_request",
    requestId: res.headers.get("x-request-id"),
  });
});

// fails if: the library's rate limit reaches the browser in the library's own format (ADR-0011)
it("the 101st POST /auth/sign-out in ten seconds from one address is refused as a Problem", async () => {
  const app = createApp(makeTestDeps());
  const signOut = () =>
    app.request("/auth/sign-out", {
      method: "POST",
      headers: { origin: "http://web.test", "x-real-ip": "203.0.113.7" },
    });

  for (let attempt = 1; attempt <= 100; attempt += 1) expect((await signOut()).status).toBe(200);
  const res = await signOut();

  expect(res.headers.get("content-type")).toBe("application/problem+json");
  expect(await expectJson(res, 429, Problem)).toEqual({
    type: "about:blank",
    title: "Too many requests",
    status: 429,
    code: "bad_request",
    requestId: res.headers.get("x-request-id"),
  });
});

// fails if: a cancelled login opens a session or does not send the person back to the sign-in page
it("cancelling at the provider sends the browser to the sign-in page with the reason", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const start = await app.request("/auth/sign-in/google");
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");

  const callback = await app.request(`/auth/callback/google?error=access_denied&state=${state}`, {
    headers: { cookie: cookiesOf(start) },
  });

  expect(callback.headers.get("location")).toBe("/sign-in?error=access_denied");
  expect(cookiesOf(callback)).not.toContain("session_token");
});

// fails if: the login sends the person to another site after coming back (open redirect)
it.each([
  { name: "another site", returnTo: "https://evil.test/" },
  { name: "a protocol-relative address", returnTo: "//evil.test/" },
  { name: "a backslash address", returnTo: "/\\evil.test/" },
])("a returnTo pointing at $name is refused with 400", async ({ returnTo }) => {
  const app = createApp(makeTestDeps());

  const res = await app.request(`/auth/sign-in/google?returnTo=${encodeURIComponent(returnTo)}`);

  expect((await expectJson(res, 400, Problem)).code).toBe("validation_failed");
});

// fails if: a provider other than Google and Microsoft can be asked for
it("an unknown provider is refused with 400", async () => {
  const app = createApp(makeTestDeps());

  const res = await app.request("/auth/sign-in/github");

  expect((await expectJson(res, 400, Problem)).code).toBe("validation_failed");
});

// fails if: a route of the login library other than the five of the product is reachable
it.each([
  { method: "GET", path: "/auth/get-session" },
  { method: "GET", path: "/auth/ok" },
  { method: "POST", path: "/auth/sign-in/social" },
  { method: "POST", path: "/auth/sign-in/email" },
  { method: "POST", path: "/auth/sign-in/magic-link" },
  { method: "POST", path: "/auth/organization/invite-member" },
  { method: "POST", path: "/auth/organization/accept-invitation" },
  { method: "POST", path: "/auth/sign-up/email" },
  { method: "POST", path: "/auth/organization/create" },
])("$method $path answers 404", async ({ method, path }) => {
  const app = createApp(makeTestDeps());

  const res = await app.request(path, {
    method,
    headers: { origin: "http://web.test", "content-type": "application/json" },
    ...(method === "POST" ? { body: JSON.stringify({ provider: "google", email: "a@b.test", password: "x" }) } : {}),
  });

  expect(res.status).toBe(404);
});

const emailLink = (app: ReturnType<typeof createApp>, body: unknown) =>
  app.request("/auth/email-link", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** The link as the browser opens it: the web's /api/auth/... reaches the API's /auth/... */
const apiPathOf = (link: string) => {
  const url = new URL(link);
  return `${url.pathname.replace(/^\/api/, "")}${url.search}`;
};

// fails if: the email link does not reach the address, or opening it does not sign the person in
it("POST /auth/email-link emails a link that signs the person in once and lands on returnTo", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);

  const sent = await emailLink(app, { email: " Ada@Example.com ", returnTo: "/rooms" });
  expect(sent.status).toBe(204);
  const link = apiPathOf(deps.mailer.lastLinkTo("ada@example.com"));

  const opened = await app.request(link);
  const again = await app.request(link);

  expect(opened.headers.get("location")).toBe("http://web.test/rooms");
  const me = await expectJson(await app.request("/me", { headers: { cookie: cookiesOf(opened) } }), 200, MeResponse);
  expect(me.user.email).toBe("ada@example.com");
  expect(again.headers.get("location")).toBe("http://web.test/sign-in?error=INVALID_TOKEN");
  expect(cookiesOf(again)).not.toContain("session_token");
});

// fails if: an invalid address or a returnTo to another site reaches the login library
it.each([
  { name: "an invalid address", body: { email: "not-an-email" } },
  { name: "a returnTo to another site", body: { email: "ada@example.com", returnTo: "//evil.test/" } },
])("POST /auth/email-link with $name is refused with 400 and sends nothing", async ({ body }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);

  const res = await emailLink(app, body);

  expect((await expectJson(res, 400, Problem)).code).toBe("validation_failed");
  expect(deps.mailer.sent).toEqual([]);
});
