import { AgentResponse, MeResponse, Problem, StartConnectionResponse, WorkspaceResponse } from "@agora/contracts";
import { cookiesOf, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const atlas = { name: "Atlas", description: "Summarizes the Room", instructions: "Be brief.", model: "test-small" };

// The app's own origin in the tests (`makeTestDeps().webOrigin`), and another origin of the same site: a sibling
// subdomain gets the session cookie on a POST, since SameSite=Lax only holds back what comes from another site.
const APP = "http://web.test";
const SIBLING = "http://files.web.test";

/** Only the cookie of the signed-in browser: each request says for itself where it comes from. */
async function sessionCookie(deps: TestDeps) {
  return (await signIn(deps, "google", ada)).get("cookie") ?? "";
}

/** Ada signs in, creates a workspace and the agent Atlas, all from the app. */
async function adaWithAtlas(app: App, deps: TestDeps) {
  const cookie = await sessionCookie(deps);
  const json = { cookie, origin: APP, "content-type": "application/json" };
  await expectJson(
    await app.request("/workspaces", { method: "POST", headers: json, body: JSON.stringify({ name: "Acme" }) }),
    201,
    WorkspaceResponse,
  );
  const agent = await expectJson(
    await app.request("/agents", { method: "POST", headers: json, body: JSON.stringify(atlas) }),
    201,
    AgentResponse,
  );
  return { cookie, agent };
}

/** The request of an HTML form that posts itself, with no field, the way a page of `origin` would send it. */
const formPost = (cookie: string, origin: string) => ({
  method: "POST",
  headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" },
  body: "",
});

// fails if: a page of another origin of the same site, holding the person's cookie, archives the agent (audit I1)
it("a form from another origin of the same site does not archive the agent", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { cookie, agent } = await adaWithAtlas(app, deps);

  const res = await app.request(`/agents/${agent.id}/archive`, formPost(cookie, SIBLING));

  expect(await expectJson(res, 403, Problem)).toEqual({
    type: "about:blank",
    status: 403,
    code: "bad_request",
    title: "Request from an untrusted origin",
    requestId: expect.any(String),
  });
  const card = await expectJson(await app.request(`/agents/${agent.id}`, { headers: { cookie } }), 200, AgentResponse);
  expect(card.archived).toBe(false);
  expect(card.version).toBe(1);
});

// fails if: the check refuses the app's own pages, so a person can no longer archive an agent from the catalog
it("a request from the app's origin archives the agent", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { cookie, agent } = await adaWithAtlas(app, deps);

  const res = await app.request(`/agents/${agent.id}/archive`, formPost(cookie, APP));

  expect((await expectJson(res, 200, AgentResponse)).archived).toBe(true);
});

// fails if: a missing or `null` Origin is let through: a sandboxed frame or a privacy redirect sends `null`, and a
// change with a cookie but no Origin does not come from a page of the app
it.each([
  { case: "a null Origin", headers: { origin: "null" } },
  { case: "no Origin", headers: {} },
  { case: "another site's Origin", headers: { origin: "https://evil.test" } },
  { case: "the app's origin with another scheme", headers: { origin: "https://web.test" } },
  { case: "the app's origin with another port", headers: { origin: "http://web.test:8080" } },
])("a change with the cookie and $case is refused", async ({ headers }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { cookie, agent } = await adaWithAtlas(app, deps);

  const res = await app.request(`/agents/${agent.id}/archive`, {
    method: "POST",
    headers: { cookie, ...headers, "content-type": "application/x-www-form-urlencoded" },
  });

  expect((await expectJson(res, 403, Problem)).title).toBe("Request from an untrusted origin");
  const card = await expectJson(await app.request(`/agents/${agent.id}`, { headers: { cookie } }), 200, AgentResponse);
  expect(card.archived).toBe(false);
});

// fails if: the check trusts the Host header, which whoever sends the request chooses, instead of the configured origin
it("a Host header made to match the foreign Origin does not let the change through", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { cookie, agent } = await adaWithAtlas(app, deps);

  const res = await app.request(`http://files.web.test/agents/${agent.id}/archive`, {
    ...formPost(cookie, SIBLING),
    headers: { ...formPost(cookie, SIBLING).headers, host: "files.web.test", "x-forwarded-host": "files.web.test" },
  });

  expect(res.status).toBe(403);
  const card = await expectJson(await app.request(`/agents/${agent.id}`, { headers: { cookie } }), 200, AgentResponse);
  expect(card.archived).toBe(false);
});

// fails if: the API's own Host is required, which would refuse the app behind the proxy, where the API sees its own
// internal address in Host and the web's origin in Origin
it("the app's origin passes whatever Host the API is reached at", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { cookie, agent } = await adaWithAtlas(app, deps);

  const res = await app.request(`http://api.internal:3000/agents/${agent.id}/archive`, formPost(cookie, APP));

  expect((await expectJson(res, 200, AgentResponse)).archived).toBe(true);
});

// fails if: a request without a cookie is refused for its origin, which would turn a missing session into a 403
it("without a cookie the origin is not what refuses: the route answers 401 as to anyone without a session", async () => {
  const app = createApp(makeTestDeps());

  const res = await app.request("/agents", {
    method: "POST",
    headers: { origin: SIBLING, "content-type": "application/json" },
    body: JSON.stringify(atlas),
  });

  expect((await expectJson(res, 401, Problem)).code).toBe("unauthorized");
});

// fails if: the check stops a read: reading sends no Origin on a same-origin GET, and changes nothing
it("a read with the cookie and no Origin is answered", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { cookie, agent } = await adaWithAtlas(app, deps);

  const res = await app.request(`/agents/${agent.id}`, { headers: { cookie } });

  expect((await expectJson(res, 200, AgentResponse)).id).toBe(agent.id);
});

// fails if: a refusal is not logged with its reason, or the line carries the cookie or the origin sent (#322)
it.each([
  { reason: "untrusted", headers: { origin: SIBLING } },
  { reason: "null", headers: { origin: "null" } },
  { reason: "missing", headers: {} },
])("a refusal is logged with the reason $reason and without the cookie nor the origin", async ({ reason, headers }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { cookie, agent } = await adaWithAtlas(app, deps);
  const before = deps.logger.lines.length;

  await app.request(`/agents/${agent.id}/archive`, { method: "POST", headers: { cookie, ...headers } });

  const lines = deps.logger.lines.slice(before);
  expect(lines.filter((line) => line.msg === "request refused for its origin")).toEqual([
    expect.objectContaining({ level: "warn", reason, method: "POST" }),
  ]);
  const logged = JSON.stringify(lines);
  expect(logged).not.toContain(cookie.split("=")[1]);
  expect(logged).not.toContain("files.web.test");
});

// Every route of the API that may change state. A new one goes here in the pull request that creates it, and the test
// below fails until it does: it is then refused from another origin like these.
const WRITE_ROUTES = [
  // #1405: an Owner decides on an agent's request for a Tool.
  "POST /tool-requests/:toolRequestId/decision",
  // Launch pack (ADR-0119 to ADR-0126).
  "DELETE /approval-rules/:ruleId",
  "DELETE /push/subscriptions",
  "DELETE /routines/:routineId",
  "PATCH /routines/:routineId",
  "POST /hooks/routines/:token",
  "POST /onboarding/checklist/dismiss",
  "POST /onboarding/invite/done",
  // #1412 (ADR-0172): the knowledge and plan steps of the first run.
  "POST /onboarding/knowledge/done",
  "POST /onboarding/plan/done",
  "POST /push/subscriptions",
  "POST /routines",
  "POST /routines/:routineId/pause",
  "POST /routines/:routineId/resume",
  "POST /routines/:routineId/run",
  "POST /routines/:routineId/webhook-token",
  "POST /team-templates/:templateId/team",
  "PUT /onboarding/company",
  "PUT /rooms/:roomId/replies/:seq/rating",
  "POST /auth/email-link",
  "POST /auth/sign-out",
  "POST /workspaces",
  "POST /rooms",
  "POST /conversations",
  "POST /conversations/:conversationId/proposals/:proposalId/accept",
  "POST /conversations/:conversationId/proposals/:proposalId/decline",
  "PATCH /conversations/:conversationId",
  "DELETE /conversations/:conversationId",
  // ADR-0135: opening a direct message may create one.
  "POST /direct-messages",
  "PATCH /rooms/:roomId",
  "POST /rooms/:roomId/archive",
  "POST /rooms/:roomId/restore",
  "POST /rooms/:roomId/attachments",
  "POST /rooms/:roomId/draft-rewrites",
  "POST /rooms/:roomId/messages",
  "POST /rooms/:roomId/reactions",
  "POST /rooms/:roomId/memory",
  "POST /rooms/:roomId/memory/:memoryId/forget",
  "POST /rooms/:roomId/memory/:memoryId/contest",
  "POST /rooms/:roomId/memory/:memoryId/erase",
  "PUT /rooms/:roomId/memory/settings",
  "PUT /rooms/:roomId/memory/workspace-settings",
  // #1328: an admin switches how the Room's agents join the conversation.
  "PUT /rooms/:roomId/turn-taking",
  "PUT /rooms/:roomId/welcome",
  "PUT /room-memory/settings",
  "POST /memory-propagation/routes",
  "POST /rooms/:roomId/read",
  "POST /rooms/:roomId/agents",
  "DELETE /rooms/:roomId/agents/:agentId",
  // #1043: a call of the Room; #1214: getting into it; and the webhooks of the call media and the calendar invites,
  // without a session.
  "POST /rooms/:roomId/calls",
  "DELETE /rooms/:roomId/calls/:callId",
  "POST /rooms/:roomId/call/join",
  "POST /internal/call-media/webhooks",
  "POST /internal/calendar/invites",
  // ADR-0150: an Owner's checkout of a paid plan, and the payment provider's webhooks, without a session; ADR-0152:
  // the Owner's portal and plan change.
  "POST /billing/checkout",
  "POST /billing/portal",
  "POST /billing/plan",
  // ADR-0161: an Owner's top-up checkout and automatic top-up.
  "POST /billing/top-ups/checkout",
  "PUT /billing/auto-top-up",
  "DELETE /billing/auto-top-up",
  // ADR-0164: an Owner sets an agent's usage limits.
  "PUT /billing/agent-caps/:agentId",
  // ADR-0165: an Owner resumes the Routines paused for spending fast.
  "POST /billing/spend-pause/release",
  "POST /internal/payments/webhooks",
  // #1216: the call's voice bridge, with its own token and no session.
  "POST /internal/call-bridge/calls/:callId/join",
  "POST /internal/call-bridge/calls/:callId/utterances",
  // #1217: the bridge tells the end of a reply it said.
  "POST /internal/call-bridge/calls/:callId/speech/:runId/ended",
  // #1243: the meeting gateway takes a meeting and tells where it is, with its own token and no session.
  "POST /internal/meeting-gateway/meetings/claim",
  "POST /internal/meeting-gateway/calls/:callId/state",
  // #1339: the bridge and the gateway report a call's minutes, with their own tokens and no session.
  "POST /internal/call-bridge/calls/:callId/usage",
  "POST /internal/meeting-gateway/calls/:callId/usage",
  "POST /rooms/:roomId/join",
  "POST /rooms/:roomId/members",
  "POST /rooms/:roomId/access-requests",
  "PATCH /rooms/:roomId/members/:userId",
  "DELETE /rooms/:roomId/members/:userId",
  "POST /rooms/:roomId/runs/:runId/dismiss",
  "POST /rooms/:roomId/runs/:runId/retry",
  "POST /rooms/:roomId/approvals/:approvalId/decision",
  "POST /rooms/:roomId/runs/:runId/stop",
  "POST /realtime/heartbeat",
  "POST /realtime/typing",
  "PUT /models",
  "DELETE /models/subscriptions/openai-codex",
  "POST /models/subscriptions/openai-codex/connect",
  "POST /models/subscriptions/openai-codex/poll",
  "PUT /members/:userId/role",
  "PUT /members/:userId/agent-permission",
  "DELETE /members/:userId",
  "PUT /governance",
  "POST /security/domains",
  "POST /security/domains/:domainId/verify",
  "DELETE /security/domains/:domainId",
  "POST /groups",
  "PATCH /groups/:groupId",
  "DELETE /groups/:groupId",
  "PUT /groups/:groupId/members/:userId",
  "DELETE /groups/:groupId/members/:userId",
  "POST /invites/preview",
  "POST /invites/accept",
  "POST /invites",
  "POST /invites/:inviteId/resend",
  "POST /invites/:inviteId/revoke",
  "POST /agents",
  "POST /agents/:agentId/knowledge-impact",
  "POST /agents/assist",
  "PUT /agents/:agentId",
  "POST /agents/:agentId/access-requests",
  "POST /agents/:agentId/archive",
  "POST /agents/:agentId/restore",
  "PUT /agents/:agentId/talk-audience",
  "POST /collections",
  "PATCH /collections/:collectionId",
  "PUT /collections/:collectionId/items",
  "PUT /collections/:collectionId/audience",
  "POST /collections/:collectionId/files",
  "DELETE /collections/:collectionId/files/:fileId",
  "DELETE /collections/:collectionId",
  "PUT /collections/:collectionId/grants/:userId",
  "PATCH /collections/:collectionId/grants/:userId",
  "DELETE /collections/:collectionId/grants/:userId",
  "PUT /collections/:collectionId/groups/:groupId",
  "PATCH /collections/:collectionId/groups/:groupId",
  "DELETE /collections/:collectionId/groups/:groupId",
  "POST /library/files",
  "POST /library/skills",
  "POST /library/skills/assist",
  "POST /library/skills/:skillId/archive",
  "POST /library/skills/:skillId/restore",
  "POST /library/connections/start",
  "POST /library/connections/:connectionId/reconnect",
  "POST /library/connections/:connectionId/roots/refresh",
  "PUT /library/connections/:connectionId/selection",
  "PUT /library/skills/:skillId",
  "DELETE /library/connections/:connectionId",
  "DELETE /library/files/:fileId",
  "POST /library/tools",
  "PUT /library/tools/:toolId/access/:agentId",
  "PUT /library/tools/:toolId/audience",
  "PUT /library/tools/:toolId/operations",
  "POST /library/tools/:toolId/token",
  "POST /library/tools/oauth/start",
  "POST /library/tools/:toolId/reconnect",
  "POST /me/waitlist",
  "POST /me/join",
  // #1232: Send feedback to the Agora team.
  "POST /feedback",
  "POST /me/tools/:toolId/connect",
  "DELETE /me/tools/:toolId/account",
  "DELETE /library/tools/:toolId",
];

const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];

// fails if: a route that changes state is registered and left out of the list, so nothing proves it refuses another
// origin
it("the list holds every route of the API that may change state", () => {
  const registered = createApp(makeTestDeps())
    .routes.filter((route) => route.method !== "ALL" && !SAFE_METHODS.includes(route.method))
    .map((route) => `${route.method} ${route.path}`);

  expect([...new Set(registered)].sort()).toEqual([...WRITE_ROUTES].sort());
});

const ID = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const PARAMS: Record<string, string> = {
  roomId: `room_${ID}`,
  memoryId: `memory_${ID}`,
  agentId: `agent_${ID}`,
  collectionId: `collection_${ID}`,
  userId: `user_${ID}`,
  runId: `run_${ID}`,
  inviteId: `invite_${ID}`,
  connectionId: `connection_${ID}`,
  toolId: `tool_${ID}`,
  fileId: `file_${ID}`,
  conversationId: `room_${ID}`,
  proposalId: `proposal_${ID}`,
  ruleId: `approvalrule_${ID}`,
  routineId: `routine_${ID}`,
  templateId: "product",
  token: "token",
  seq: "1",
};

/** `route` sent with Ada's cookie from `origin`, its parameters filled with ids of the right shape. */
function sendRoute(app: App, route: string, cookie: string, origin: string) {
  const [method = "", pattern = ""] = route.split(" ");
  const path = pattern.replace(/:(\w+)/g, (_, name: string) => PARAMS[name] ?? name);
  return app.request(path, {
    method,
    headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ name: "Acme", text: "hi", eventId: ID }),
  });
}

const refusals = (deps: TestDeps) => deps.logger.lines.filter((line) => line.msg === "request refused for its origin");

// fails if: one route that changes state runs from another origin of the same site with the person's cookie; the log
// line tells our refusal apart from one by the route itself (Better Auth refuses the sign-out on its own too)
it.each(WRITE_ROUTES)("%s with the cookie from another origin of the same site is refused", async (route) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { cookie } = await adaWithAtlas(app, deps);

  const res = await sendRoute(app, route, cookie, SIBLING);

  expect((await expectJson(res, 403, Problem)).title).toBe("Request from an untrusted origin");
  expect(refusals(deps)).toHaveLength(1);
});

// fails if: the new memory controls accept a cookie without an explicit trusted browser origin
it.each(
  [
    "POST /rooms/:roomId/memory/:memoryId/contest",
    "PUT /rooms/:roomId/memory/workspace-settings",
    "PUT /room-memory/settings",
    "POST /memory-propagation/routes",
  ].flatMap((route) => [
    { route, origin: undefined },
    { route, origin: "null" },
  ]),
)("$route refuses origin $origin before its handler", async ({ route, origin }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { cookie } = await adaWithAtlas(app, deps);
  const [method, pattern] = route.split(" ");
  if (!method || !pattern) throw new Error("Missing route fixture");
  const path = pattern.replace(/:(\w+)/g, (_, name: string) => PARAMS[name] ?? name);
  const res = await app.request(path, {
    method,
    headers: { cookie, "content-type": "application/json", ...(origin !== undefined && { origin }) },
    body: JSON.stringify({ enabled: false, eventId: ID }),
  });
  expect((await expectJson(res, 403, Problem)).title).toBe("Request from an untrusted origin");
  expect(refusals(deps)).toHaveLength(1);
});

// fails if: a trusted propagation request never reaches the handler after passing origin and body validation
it("a memory propagation request from the app reaches the handler", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { cookie } = await adaWithAtlas(app, deps);

  const res = await app.request("/memory-propagation/routes", {
    method: "POST",
    headers: { cookie, origin: APP, "content-type": "application/json" },
    body: JSON.stringify({ roomId: `room_${ID}`, collectionId: `collection_${ID}` }),
  });

  expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
  expect(refusals(deps)).toEqual([]);
});

// fails if: the check refuses one of these routes from the app's own origin
it.each(WRITE_ROUTES)("%s with the cookie from the app's origin reaches the route", async (route) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { cookie } = await adaWithAtlas(app, deps);

  await sendRoute(app, route, cookie, APP);

  expect(refusals(deps)).toEqual([]);
});

/** What the browser sends when the provider's page sends it back: a navigation from another site, with no Origin. */
const BACK_FROM_PROVIDER = { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" };

// fails if: the check stops the login: the return from Google or Microsoft is a navigation from their site, with the
// state cookie, and the first change afterwards comes from the app
it.each(["google", "microsoft"] as const)(
  "signing in with %s through the routes still opens a session",
  async (provider) => {
    const deps = makeTestDeps();
    const app = createApp(deps);

    const start = await app.request(`/auth/sign-in/${provider}`);
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const code = deps.oauth.approve(provider, ada);
    const back = await app.request(`/auth/callback/${provider}?code=${code}&state=${state}`, {
      headers: { cookie: cookiesOf(start), ...BACK_FROM_PROVIDER },
    });
    const cookie = cookiesOf(back);

    expect(back.status).toBe(302);
    expect(cookie).toContain("session_token");
    const me = await expectJson(await app.request("/me", { headers: { cookie } }), 200, MeResponse);
    expect(me.user.email).toBe("ada@acme.test");
    const created = await app.request("/workspaces", {
      method: "POST",
      headers: { cookie, origin: APP, "content-type": "application/json" },
      body: JSON.stringify({ name: "Acme" }),
    });
    // Past the origin check either way. #1413 (ADR-0173): open sign-up asks for a confirmed address, and a personal
    // Microsoft account's ID token carries no `email_verified`, so its creation is refused by sign-up, not by origin.
    expect(created.status).toBe(provider === "google" ? 201 : 403);
    if (provider === "microsoft") expect(await created.json()).toMatchObject({ code: "email_unverified" });
  },
);

// fails if: the check stops the reconnection of a source: the start and the reconnect are changes from the app, and the
// return from Notion a navigation from its site with the session cookie and no Origin
it("an Owner still connects and reconnects Notion from the app", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { cookie } = await adaWithAtlas(app, deps);
  const fromApp = { cookie, origin: APP, "content-type": "application/json" };
  const wiki = { id: "notion-ws-1", name: "Acme wiki", email: null };
  const returnTo = async (authorizationUrl: string) => {
    const back = deps.connectionCredentials.approve(authorizationUrl, wiki);
    const landed = await app.request(`/library/connections/callback?${new URLSearchParams(back)}`, {
      headers: { cookie, ...BACK_FROM_PROVIDER },
    });
    expect(landed.status).toBe(302);
    return Object.fromEntries(new URL(landed.headers.get("location") ?? "").searchParams);
  };

  const started = await expectJson(
    await app.request("/library/connections/start", {
      method: "POST",
      headers: fromApp,
      body: JSON.stringify({ provider: "notion" }),
    }),
    200,
    StartConnectionResponse,
  );
  const connectionId = (await returnTo(started.authorizationUrl)).connected ?? "";
  const restarted = await expectJson(
    await app.request(`/library/connections/${connectionId}/reconnect`, { method: "POST", headers: fromApp }),
    200,
    StartConnectionResponse,
  );

  expect(connectionId).toMatch(/^connection_/);
  expect(await returnTo(restarted.authorizationUrl)).toEqual({ reconnected: connectionId });
});
