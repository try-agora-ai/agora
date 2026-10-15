import { expect, it } from "vitest";
import { makeTestDeps, testIdentity } from "../../testing/deps.ts";
import { cookiesOf, signIn } from "../../testing/sign-in.ts";
import { testWorker } from "../../testing/worker.ts";
import { createAuth } from "./better-auth-identity.ts";

const ada = { subject: "google-sub-ada", email: "ada@example.com", name: "Ada Lovelace" };
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const startRequest = (provider: string, ip = "203.0.113.7") =>
  new Request(`http://api.test/auth/sign-in/${provider}`, { headers: { "x-real-ip": ip } });

// fails if: the login does not open a session that reads back as the person the provider described; the fake
// Microsoft token carries no email_verified claim, as many real accounts, so its address is not taken as confirmed
it.each([
  { provider: "google" as const, emailVerified: true },
  { provider: "microsoft" as const, emailVerified: false },
])("signing in with $provider opens a session for the person", async ({ provider, emailVerified }) => {
  const deps = makeTestDeps();

  const headers = await signIn(deps, provider, ada);

  const session = await deps.identity.readSession(headers);
  expect(session).toEqual({
    user: { id: expect.stringMatching(UUID_V7), name: "Ada Lovelace", email: "ada@example.com", emailVerified },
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

// fails if: the Drizzle tables drift from the models Better Auth reads and writes
it("our tables cover every model Better Auth uses", async () => {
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

  await expect(check).resolves.toBeNull();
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

const linkRequest = (deps: ReturnType<typeof makeTestDeps>, email: string, ip = "203.0.113.7") =>
  deps.identity.sendSignInLink(
    new Request("http://api.test/auth/sign-in/email", { method: "POST", headers: { "x-real-ip": ip } }),
    { email, returnTo: "/rooms" },
    deps.logger,
  );

/** Opens the emailed link as the browser would reach the API: /api/auth/... on the web becomes /auth/... */
const openLink = (deps: ReturnType<typeof makeTestDeps>, link: string) => {
  const url = new URL(link);
  return deps.identity.finishEmailSignIn(
    new Request(`http://api.test${url.pathname.replace(/^\/api/, "")}${url.search}`),
    deps.logger,
  );
};

// fails if: the email link does not open a session for its address, or the address is not taken as confirmed
it("the emailed link opens a session for the address, confirmed, and lands on returnTo", async () => {
  const deps = makeTestDeps();

  expect(await linkRequest(deps, "ada@example.com")).toEqual({ ok: true });
  const [email] = deps.mailer.sent;
  expect(email).toEqual({
    kind: "sign_in_link",
    to: "ada@example.com",
    subject: "Your sign-in link for Ágora",
    text: expect.stringContaining("http://web.test/api/auth/magic-link/verify?token="),
  });
  const response = await openLink(deps, deps.mailer.lastLinkTo("ada@example.com"));

  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("http://web.test/rooms");
  const session = await deps.identity.readSession(new Headers({ cookie: cookiesOf(response) }));
  expect(session?.user).toEqual({
    id: expect.stringMatching(UUID_V7),
    name: "ada",
    email: "ada@example.com",
    emailVerified: true,
  });
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ level: "info", msg: "login succeeded", provider: "email_link" }),
  );
});

// fails if: the link works twice, or after it expires
it("the emailed link works once, and not after it expires", async () => {
  const deps = makeTestDeps();
  await linkRequest(deps, "ada@example.com");
  const used = deps.mailer.lastLinkTo("ada@example.com");
  await openLink(deps, used);
  await linkRequest(deps, "grace@example.com");
  const late = deps.mailer.lastLinkTo("grace@example.com");
  await testWorker().db.$client.query("update verification set expires_at = now() - interval '1 second'");

  const again = await openLink(deps, used);
  const expired = await openLink(deps, late);

  for (const response of [again, expired]) {
    expect(response.headers.get("location")).toBe("http://web.test/sign-in?error=INVALID_TOKEN");
    expect(cookiesOf(response)).not.toContain("session_token");
  }
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ level: "warn", msg: "login failed", provider: "email_link", reason: "INVALID_TOKEN" }),
  );
});

// fails if: the link's token is stored as it is or reaches a log line, or the address reaches a log line
it("the link's token is stored only as a hash, and neither it nor the address reach the logs", async () => {
  const deps = makeTestDeps();
  await linkRequest(deps, "ada@example.com");
  const token = new URL(deps.mailer.lastLinkTo("ada@example.com")).searchParams.get("token") ?? "";

  const { rows } = await testWorker().db.$client.query("select identifier, value from verification");

  expect(token).toMatch(/^[A-Za-z]{32}$/);
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toContain(token);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(token);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("ada@example.com");
});

// fails if: an `error` written into returnTo turns a login that opened a session into a failure, or its text
// reaches the log (ADR-0014): returnTo is the person's input, and the redirect after success carries it
it("a login that opens a session is logged as a success, whatever returnTo carries", async () => {
  const deps = makeTestDeps();
  await deps.identity.sendSignInLink(
    new Request("http://api.test/auth/sign-in/email", { method: "POST" }),
    { email: "ada@example.com", returnTo: "/rooms?error=ada@example.com" },
    deps.logger,
  );

  const response = await openLink(deps, deps.mailer.lastLinkTo("ada@example.com"));

  expect(cookiesOf(response)).toContain("session_token");
  expect(deps.logger.lines.map((line) => line.msg)).toContain("login succeeded");
  expect(deps.logger.lines.map((line) => line.msg)).not.toContain("login failed");
  expect(JSON.stringify(deps.logger.lines)).not.toContain("ada@example.com");
});

// fails if: the `error` the provider sends back is copied to the log as it came; anyone can call the callback
// with any text in it
it.each([
  { error: "access_denied", reason: "access_denied" },
  { error: "ada@example.com", reason: "unrecognized" },
])("a failed callback logs a known reason, never the text received: $error", async ({ error, reason }) => {
  const deps = makeTestDeps();
  const start = await deps.identity.startSignIn(
    startRequest("google"),
    { provider: "google", returnTo: "/" },
    deps.logger,
  );
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");

  await deps.identity.finishSignIn(
    new Request(`http://api.test/auth/callback/google?error=${encodeURIComponent(error)}&state=${state}`, {
      headers: { cookie: cookiesOf(start) },
    }),
    "google",
    deps.logger,
  );

  expect(deps.logger.lines.filter((line) => line.msg === "login failed")).toEqual([
    expect.objectContaining({ level: "warn", provider: "google", reason }),
  ]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("ada@example.com");
});

// fails if: the email links can be requested without limit from one address
it("the 11th sign-in link in a minute from one address is refused and sends nothing", async () => {
  const deps = makeTestDeps();
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    expect(await linkRequest(deps, `p${attempt}@example.com`)).toEqual({ ok: true });
  }

  expect(await linkRequest(deps, "p11@example.com")).toEqual({ ok: false, reason: "rate_limited" });
  expect(await linkRequest(deps, "p12@example.com", "198.51.100.4")).toEqual({ ok: true });
  expect(deps.mailer.sent.map((email) => email.to)).not.toContain("p11@example.com");
});
