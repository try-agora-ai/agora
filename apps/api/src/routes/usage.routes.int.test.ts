import {
  AgentResponse,
  CreditUsageResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RoomCreatedResponse,
  RoomEvent,
  WorkspaceResponse,
  WorkspaceUsageResponse,
} from "@agora/contracts";
import { joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #949: Manage → Usage, through the route the web uses.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

// The test clock is fixed at 2026-01-01T00:00:00.000Z: the last day of 2025 in São Paulo.
const JANUARY = "?from=2026-01-01T00:00:00.000Z&to=2026-02-01T00:00:00.000Z&timeZone=UTC";

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${counter.toString().padStart(12, "0")}`;
};

const post = (app: App, session: Headers, path: string, body: object) =>
  app.request(path, { method: "POST", headers: json(session), body: JSON.stringify(body) });

/** `account`'s workspace with Atlas in the Room "Launch" and one run of it, which spent `costMicroUsd`. */
async function workspaceWithRun(app: App, deps: TestDeps, account: typeof ada, name: string, costMicroUsd: number) {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(await post(app, session, "/workspaces", { name }), 201, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  const roomId = (await expectJson(await post(app, session, "/rooms", { name: "Launch" }), 201, RoomCreatedResponse))
    .id;
  const atlas = await expectJson(
    await post(app, session, "/agents", {
      name: "Atlas",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
    }),
    201,
    AgentResponse,
  );
  await post(app, session, `/rooms/${roomId}/agents`, { eventId: nextEventId(), agentId: atlas.id });
  await expectJson(
    await post(app, session, `/rooms/${roomId}/messages`, {
      eventId: nextEventId(),
      text: "@Atlas sum it up",
      mentions: [{ type: "agent", id: atlas.id }],
      mentionSpans: [{ start: 0, end: 6, type: "agent", id: atlas.id }],
    }),
    201,
    RoomEvent,
  );
  // What a run spent is written by the worker as it works; the test writes it directly.
  await deps.db.$client.query("update run set cost_micro_usd = $1 where workspace_id = $2", [
    costMicroUsd,
    fromPublicId("workspace", workspace.id),
  ]);
  return { session, userId: me.user.id, workspaceId: workspace.id, atlasId: atlas.id };
}

// fails if: the route does not answer the Owner with their own workspace's usage in the contract's shape, with public
// ids, or a day is not cut in the query's time zone
it("an Owner gets the month's usage of their own workspace, by agent, person and day", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRun(app, deps, ada, "Acme", 120_000);
  await workspaceWithRun(app, deps, zed, "Globex", 9_000_000);

  const body = await expectJson(
    await app.request(`/usage${JANUARY}`, { headers: acme.session }),
    200,
    WorkspaceUsageResponse,
  );

  expect(body).toEqual({
    total: { count: 1, costMicroUsd: 120_000 },
    agents: [{ agentId: acme.atlasId, agentName: "Atlas", count: 1, costMicroUsd: 120_000 }],
    people: [{ userId: acme.userId, name: "Ada", count: 1, costMicroUsd: 120_000 }],
    days: [{ day: "2026-01-01", count: 1, costMicroUsd: 120_000 }],
  });
  const saoPaulo = await expectJson(
    await app.request(`/usage?from=2025-12-01T03:00:00.000Z&to=2026-01-01T03:00:00.000Z&timeZone=America/Sao_Paulo`, {
      headers: acme.session,
    }),
    200,
    WorkspaceUsageResponse,
  );
  expect(saoPaulo.days).toEqual([{ day: "2025-12-31", count: 1, costMicroUsd: 120_000 }]);
});

// fails if: a member of the workspace learns the usage exists, or reads what its runs cost
it("a member of the workspace finds no usage, with 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRun(app, deps, ada, "Acme", 120_000);
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, fromPublicId("workspace", acme.workspaceId) ?? "", "member");

  const refused = await app.request(`/usage${JANUARY}`, { headers: beaSession });

  // The same body as an address that does not exist, so the refusal does not tell that Usage is there.
  expect(await expectJson(refused, 404, Problem)).toMatchObject({ status: 404, code: "not_found", title: "Not found" });
  expect((await app.request(`/usage${JANUARY}`)).status).toBe(401);
});

// fails if: a time zone the runtime does not know, or a missing period, reaches the database instead of a 400
it.each([
  ["an unknown time zone", "?from=2026-01-01T00:00:00.000Z&to=2026-02-01T00:00:00.000Z&timeZone=Mars/Olympus"],
  ["no period", "?timeZone=UTC"],
])("a query with %s is refused with 400", async (_, query) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRun(app, deps, ada, "Acme", 0);

  const body = await expectJson(await app.request(`/usage${query}`, { headers: acme.session }), 400, Problem);

  expect(body).toMatchObject({ status: 400, code: "validation_failed", title: "Invalid request" });
});

// fails if: the credits route does not answer in the contract's shape, gives a Manager money, or a member learns it
// exists (#1340); or leaves out the part estimated from a Run from before the usage events (#1348)
it("Usage in credits: the Owner gets the dollars and the profile by model, a Manager only credits, a member 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRun(app, deps, ada, "Acme", 120_000);
  const workspaceId = fromPublicId("workspace", acme.workspaceId) ?? "";
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, workspaceId, "manager");
  const zedSession = await signIn(deps, "google", zed);
  await joinWorkspace(deps, zedSession, workspaceId, "member");
  const credits = `/usage/credits${JANUARY}`;

  const owner = await expectJson(await app.request(credits, { headers: acme.session }), 200, CreditUsageResponse);
  const manager = await expectJson(await app.request(credits, { headers: beaSession }), 200, CreditUsageResponse);

  // #1348 (ADR-0156): the Run has no usage event, so it counts by what it spent: 120,000 micro-dollars at 3.
  const run = { count: 1, millicredits: 36_000 };
  const seen = {
    total: run,
    estimated: run,
    days: [{ day: "2026-01-01", ...run }],
    agents: [{ agentId: acme.atlasId, agentName: "Atlas", ...run }],
    people: [{ userId: acme.userId, name: "Ada", ...run }],
    sources: [{ source: "run", ...run }],
  };
  expect(owner).toEqual({ ...seen, costMicroUsd: 120_000, models: [] });
  expect(manager).toEqual(seen);
  expect((await expectJson(await app.request(`/usage${JANUARY}`, { headers: beaSession }), 404, Problem)).code).toBe(
    "not_found",
  );
  expect((await expectJson(await app.request(credits, { headers: zedSession }), 404, Problem)).code).toBe("not_found");
  expect((await app.request(credits)).status).toBe(401);
});
