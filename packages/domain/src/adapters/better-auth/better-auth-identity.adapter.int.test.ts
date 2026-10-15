import { expect, it } from "vitest";
import { makeTestDeps, testIdentity } from "../../testing/deps.ts";
import { cookiesOf, signIn } from "../../testing/sign-in.ts";
import { testWorker } from "../../testing/worker.ts";
import { createAuth } from "./better-auth-identity.ts";

const ada = { subject: "google-sub-ada", email: "ada@example.com", name: "Ada Lovelace" };
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const startRequest = (provider: string, ip = "203.0.113.7") =>
  new Request(`http://api.test/auth/sign-in/${provider}`, { headers: { "x-real-ip": ip } });

// fails if: the login does not open a session that reads back as the person the provider described
it.each(["google", "microsoft"] as const)("signing in with %s opens a session for the person", async (provider) => {
  const deps = makeTestDeps();

  const headers = await signIn(deps, provider, ada);

  const session = await deps.identity.readSession(headers);
  expect(session).toEqual({
    user: { id: expect.stringMatching(UUID_V7), name: "Ada Lovelace", email: "ada@example.com" },
    activeWorkspaceId: null,
  });
  expect(deps.oauth.tokenRequests.map((request) => request.provider)).toEqual([provider]);
});

// fails if: the start of the login does not send the person to the provider with a state bound to a cookie
it("the start redirects to the provider with state, PKCE and our callback address", async () => {
  const deps = makeTestDeps();

  const response = await deps.identity.startSignIn(
    startRequest("google"),
    { provider: "google", returnTo: "/" },
    deps.logger,
  );

  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location") ?? "");
  expect(`${location.origin}${location.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(location.searchParams.get("redirect_uri")).toBe("http://web.test/api/auth/callback/google");
  expect(location.searchParams.get("code_challenge_method")).toBe("S256");
  expect(location.searchParams.get("state")).toEqual(expect.any(String));
  expect(cookiesOf(response)).toContain("agora.state=");
});

// fails if: signing in again with the same provider account creates a second person
it("signing in again with the same account is the same person", async () => {
  const deps = makeTestDeps();

  const first = await deps.identity.readSession(await signIn(deps, "google", ada));
  const second = await deps.identity.readSession(await signIn(deps, "google", ada));
  const other = await deps.identity.readSession(
    await signIn(deps, "google", { subject: "google-sub-grace", email: "grace@example.com", name: "Grace Hopper" }),
  );

  expect(second?.user.id).toBe(first?.user.id);
  expect(other?.user.id).not.toBe(first?.user.id);
});

// fails if: a person who cancels at the provider gets a session, or does not land on the sign-in page
it("cancelling at the provider lands on the sign-in page with the reason and opens no session", async () => {
  const deps = makeTestDeps();
  const start = await deps.identity.startSignIn(
    startRequest("google"),
    { provider: "google", returnTo: "/" },
    deps.logger,
  );
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");

  const response = await deps.identity.finishSignIn(
    new Request(`http://api.test/auth/callback/google?error=access_denied&state=${state}`, {
      headers: { cookie: cookiesOf(start) },
    }),
    "google",
    deps.logger,
  );

  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/sign-in?error=access_denied");
  expect(cookiesOf(response)).not.toContain("session_token");
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ level: "warn", msg: "login failed", provider: "google", reason: "access_denied" }),
  );
});

// fails if: a code the provider refuses still opens a session
it("a code the provider refuses lands on the sign-in page and opens no session", async () => {
  const deps = makeTestDeps();
  const start = await deps.identity.startSignIn(
    startRequest("microsoft"),
    { provider: "microsoft", returnTo: "/" },
    deps.logger,
  );
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");

  const response = await deps.identity.finishSignIn(
    new Request(`http://api.test/auth/callback/microsoft?code=never-issued&state=${state}`, {
      headers: { cookie: cookiesOf(start) },
    }),
    "microsoft",
    deps.logger,
  );

  expect(response.headers.get("location")).toMatch(/^\/sign-in\?error=/);
  expect(cookiesOf(response)).not.toContain("session_token");
});

// fails if: the session cookie can be read by scripts, travels on cross-site requests, or skips HTTPS in production
it.each([
  {
    name: "local development over http",
    baseUrl: "http://web.test/api/auth",
    cookie: "agora.session_token=",
    secure: false,
  },
  {
    name: "production over https",
    baseUrl: "https://web.test/api/auth",
    cookie: "__Secure-agora.session_token=",
    secure: true,
  },
])(
  "the session cookie is HttpOnly and SameSite=Lax, and Secure only over https: $name",
  async ({ baseUrl, cookie, secure }) => {
    const deps = makeTestDeps();
    const identity = testIdentity(deps, deps.logger, baseUrl);

    const start = await identity.startSignIn(
      startRequest("google"),
      { provider: "google", returnTo: "/" },
      deps.logger,
    );
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");
    const code = deps.oauth.approve("google", ada);
    const response = await identity.finishSignIn(
      new Request(`http://api.test/auth/callback/google?code=${code}&state=${state}`, {
        headers: { cookie: cookiesOf(start) },
      }),
      "google",
      deps.logger,
    );

    const sessionCookie = response.headers.getSetCookie().find((line) => line.startsWith(cookie)) ?? "";
    expect(sessionCookie).toContain("HttpOnly");
    expect(sessionCookie).toContain("SameSite=Lax");
    expect(sessionCookie.includes("Secure")).toBe(secure);
  },
);

// fails if: signing out leaves the session usable on the server
it("after signing out, the old cookie no longer reads a session", async () => {
  const deps = makeTestDeps();
  const headers = await signIn(deps, "google", ada);
  const userId = (await deps.identity.readSession(headers))?.user.id;

  const response = await deps.identity.signOut(
    new Request("http://api.test/auth/sign-out", {
      method: "POST",
      headers: { ...Object.fromEntries(headers), origin: "http://web.test" },
    }),
    deps.logger,
  );

  expect(response.status).toBe(200);
  expect(await deps.identity.readSession(headers)).toBeNull();
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ level: "info", msg: "logout", userId: `user_${userId}`, workspaceId: null }),
  );
});

// fails if: a session past its expiry is still accepted
it("an expired session no longer reads", async () => {
  const deps = makeTestDeps();
  const headers = await signIn(deps, "google", ada);

  await testWorker().db.$client.query("update session set expires_at = now() - interval '1 second'");

  expect(await deps.identity.readSession(headers)).toBeNull();
});

// fails if: creating the workspace does not make the person its Owner in the session, or a new login forgets it
it("a created workspace becomes the session's workspace, and the next login lands in it", async () => {
  const deps = makeTestDeps();
  const headers = await signIn(deps, "google", ada);

  const { workspaceId } = await deps.identity.createWorkspace(headers, { name: "Acme", slug: "acme-1a2b3c" });

  expect(workspaceId).toMatch(UUID_V7);
  expect((await deps.identity.readSession(headers))?.activeWorkspaceId).toBe(workspaceId);
  const later = await signIn(deps, "google", ada);
  expect((await deps.identity.readSession(later))?.activeWorkspaceId).toBe(workspaceId);
});

// fails if: the Drizzle tables drift from the models Better Auth reads and writes, beyond what #10 brings
it("our tables cover every model Better Auth uses, except the invitations and workspace logo of #10", async () => {
  const deps = makeTestDeps();
  const auth = createAuth(
    {
      ...deps,
      secret: "test-secret-of-at-least-32-characters-long",
      baseUrl: "http://web.test/api/auth",
      google: { clientId: "id", clientSecret: "secret" },
      microsoft: { clientId: "id", clientSecret: "secret" },
    },
    { validateSchema: true },
  );

  const check = auth.api.getSession({ headers: new Headers({ cookie: "agora.session_token=unknown" }) });

  await expect(check).rejects.toThrow(
    [
      "Missing tables",
      "    invitation",
      "",
      "  Missing columns",
      "    workspace.logo",
      "    workspace.metadata",
      "",
    ].join("\n"),
  );
});

// fails if: the login can be hammered from one address, or one address blocks everyone else
it("the 11th login start in a minute from one address is refused; another address still gets through", async () => {
  const deps = makeTestDeps();
  const start = (ip: string) =>
    deps.identity.startSignIn(startRequest("google", ip), { provider: "google", returnTo: "/" }, deps.logger);

  for (let attempt = 1; attempt <= 10; attempt += 1) {
    expect((await start("203.0.113.7")).headers.get("location")).toMatch(/^https:\/\/accounts\.google\.com\//);
  }
  const refused = await start("203.0.113.7");
  const otherAddress = await start("198.51.100.4");

  expect(refused.headers.get("location")).toBe("/sign-in?error=rate_limited");
  expect(otherAddress.headers.get("location")).toMatch(/^https:\/\/accounts\.google\.com\//);
  expect(deps.logger.lines).toContainEqual(expect.objectContaining({ msg: "login failed", reason: "rate_limited" }));
});

// fails if: the provider's callback can be hammered from one address, guessing codes or states
it("the 11th callback in a minute from one address is refused; another address still gets through", async () => {
  const deps = makeTestDeps();
  const callback = (ip: string) =>
    deps.identity.finishSignIn(
      new Request("http://api.test/auth/callback/google?code=guessed&state=guessed", { headers: { "x-real-ip": ip } }),
      "google",
      deps.logger,
    );

  for (let attempt = 1; attempt <= 10; attempt += 1) {
    expect((await callback("203.0.113.7")).headers.get("location")).not.toBe("/sign-in?error=rate_limited");
  }
  const refused = await callback("203.0.113.7");
  const otherAddress = await callback("198.51.100.4");

  expect(refused.headers.get("location")).toBe("/sign-in?error=rate_limited");
  expect(otherAddress.headers.get("location")).not.toBe("/sign-in?error=rate_limited");
});
