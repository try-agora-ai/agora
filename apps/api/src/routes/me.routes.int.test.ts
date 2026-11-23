import { Problem } from "@agora/contracts";
import { makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

const WORKSPACE_ID = "workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";

// Every authenticated route of the API. A new one goes here in the pull request that creates it.
const AUTHENTICATED_ROUTES = [
  { method: "GET", path: "/me" },
  { method: "POST", path: "/me/waitlist" },
  { method: "GET", path: "/feedback" },
  { method: "POST", path: "/feedback", body: { kind: "idea", text: "Hi", screen: "/", appVersion: "dev" } },
  { method: "POST", path: "/workspaces", body: { name: "Acme" } },
  { method: "GET", path: `/workspaces/${WORKSPACE_ID}` },
  { method: "POST", path: "/rooms", body: { name: "General" } },
  { method: "GET", path: "/rooms" },
  { method: "GET", path: "/rooms/room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4" },
  { method: "GET", path: "/rooms/room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4/candidates" },
  {
    method: "POST",
    path: "/rooms/room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4/members",
    body: { eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3c0", userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5" },
  },
  {
    method: "DELETE",
    path: "/rooms/room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4/members/user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5",
    body: { eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3c0" },
  },
  {
    method: "POST",
    path: "/rooms/room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4/agents",
    body: { eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3c0", agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6" },
  },
  {
    method: "DELETE",
    path: "/rooms/room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4/agents/agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6",
    body: { eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3c0" },
  },
];

const request = (app: ReturnType<typeof createApp>, route: (typeof AUTHENTICATED_ROUTES)[number], cookie?: string) =>
  app.request(route.path, {
    method: route.method,
    // A cookie comes from a browser on the app, which sends its origin with every change (ADR-0055).
    headers: { "content-type": "application/json", ...(cookie ? { cookie, origin: "http://web.test" } : {}) },
    ...(route.body ? { body: JSON.stringify(route.body) } : {}),
  });

// fails if: an authenticated route answers anything but 401 to a request without a session
it.each(AUTHENTICATED_ROUTES)("$method $path without a session answers 401 unauthorized", async (route) => {
  const app = createApp(makeTestDeps());

  const res = await request(app, route);

  expect((await expectJson(res, 401, Problem)).code).toBe("unauthorized");
});

// fails if: a forged or unknown session cookie is taken as a session
it.each(AUTHENTICATED_ROUTES)("$method $path with an unknown session cookie answers 401", async (route) => {
  const app = createApp(makeTestDeps());

  const res = await request(app, route, "agora.session_token=forged.value");

  expect((await expectJson(res, 401, Problem)).code).toBe("unauthorized");
});
