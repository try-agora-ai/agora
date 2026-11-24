import { MeResponse, Problem, WorkspaceResponse } from "@agora/contracts";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { recordMetricsInMemory } from "@agora/telemetry/testing/metrics";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

const alice = { subject: "google-alice", email: "alice@acme.test", name: "Alice" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

type App = ReturnType<typeof createApp>;

const createWorkspace = (app: App, session: Headers, name: string) =>
  app.request("/workspaces", {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });

async function personWithWorkspace(
  app: App,
  deps: ReturnType<typeof makeTestDeps>,
  account: typeof alice,
  name: string,
) {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(await createWorkspace(app, session, name), 201, WorkspaceResponse);
  return { session, workspace };
}

// fails if: a session of workspace A reads workspace B by its id; the answer must be the one for a missing id
it("a person of workspace A reads A, and gets 404 for B even with B's valid id", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const a = await personWithWorkspace(app, deps, alice, "Acme");
  const b = await personWithWorkspace(app, deps, bob, "Globex");

  const own = await app.request(`/workspaces/${a.workspace.id}`, { headers: a.session });
  const other = await app.request(`/workspaces/${b.workspace.id}`, { headers: a.session });
  const missing = await app.request("/workspaces/workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", {
    headers: a.session,
  });

  expect(await expectJson(own, 200, WorkspaceResponse)).toEqual(a.workspace);
  expect((await expectJson(other, 404, Problem)).code).toBe("not_found");
  expect((await expectJson(missing, 404, Problem)).code).toBe("not_found");
});

// fails if: the login library's own workspace routes are reachable, letting A switch into or change B
it.each([
  { path: "/auth/organization/set-active", body: (b: string) => ({ organizationId: b }) },
  { path: "/auth/organization/update", body: (b: string) => ({ organizationId: b, data: { name: "Taken" } }) },
  { path: "/auth/organization/delete", body: (b: string) => ({ organizationId: b }) },
  { path: "/auth/organization/add-member", body: (b: string) => ({ organizationId: b, userId: "x", role: "owner" }) },
])("A cannot change B through $path: 404, and both workspaces stay as they were", async ({ path, body }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const a = await personWithWorkspace(app, deps, alice, "Acme");
  const b = await personWithWorkspace(app, deps, bob, "Globex");
  const bRaw = b.workspace.id.replace(/^workspace_/, "");

  const res = await app.request(path, {
    method: "POST",
    headers: { ...Object.fromEntries(a.session), "content-type": "application/json", origin: "http://web.test" },
    body: JSON.stringify(body(bRaw)),
  });

  expect(res.status).toBe(404);
  const meA = await expectJson(await app.request("/me", { headers: a.session }), 200, MeResponse);
  const ownB = await expectJson(
    await app.request(`/workspaces/${b.workspace.id}`, { headers: b.session }),
    200,
    WorkspaceResponse,
  );
  expect(meA.workspace?.id).toBe(a.workspace.id);
  expect(ownB).toEqual(b.workspace);
});

// fails if: the first access does not make the creator the Owner of a workspace with prefixed ids
it("creating the workspace answers 201, and GET /me then says the person is its Owner", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const session = await signIn(deps, "google", alice);

  const created = await expectJson(await createWorkspace(app, session, "  Acme Ltda.  "), 201, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);

  expect(created).toEqual({
    id: expect.stringMatching(/^workspace_/),
    name: "Acme Ltda.",
    slug: expect.stringMatching(/^acme-ltda-[0-9a-f]{6}$/),
  });
  expect(me).toEqual({
    user: { id: expect.stringMatching(/^user_/), name: "Alice", email: "alice@acme.test", photoVersion: null },
    workspace: { ...created, role: "owner", canCreateSkills: true },
  });
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ msg: "workspace created", workspaceId: created.id }),
  );
});

// fails if: an empty or blank name creates a workspace, or the refusal does not say what to fix
it.each([
  { name: "empty", input: "" },
  { name: "only spaces", input: "    " },
])("a workspace name that is $name is refused with a clear message, and nothing is created", async ({ input }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const session = await signIn(deps, "google", alice);

  const res = await createWorkspace(app, session, input);

  const problem = await expectJson(res, 400, Problem);
  expect(problem.code).toBe("validation_failed");
  expect(problem.detail).toBe("name: Enter a name for the workspace.");
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  expect(me.workspace).toBeNull();
});

// fails if: a person who already has a workspace creates a second one
it("a person who already has a workspace cannot create another: 409", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const a = await personWithWorkspace(app, deps, alice, "Acme");

  const res = await createWorkspace(app, a.session, "Second");

  expect((await expectJson(res, 409, Problem)).code).toBe("already_in_workspace");
  const me = await expectJson(await app.request("/me", { headers: a.session }), 200, MeResponse);
  expect(me.workspace?.id).toBe(a.workspace.id);
});

// fails if: a person without a workspace reaches a route that needs one
it("a person who has no workspace yet gets 403 workspace_required on a workspace route", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const b = await personWithWorkspace(app, deps, bob, "Globex");
  const session = await signIn(deps, "google", alice);

  const res = await app.request(`/workspaces/${b.workspace.id}`, { headers: session });

  expect((await expectJson(res, 403, Problem)).code).toBe("workspace_required");
});

// fails if: an id of another kind reaches the use case instead of being refused at the edge (ADR-0013)
it("a workspace id with the wrong prefix is refused with 400", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const a = await personWithWorkspace(app, deps, alice, "Acme");

  const res = await app.request(`/workspaces/${a.workspace.id.replace("workspace_", "user_")}`, { headers: a.session });

  expect((await expectJson(res, 400, Problem)).code).toBe("validation_failed");
});

// fails if: the Trial a workspace created on the web starts with is not counted as a plan transition by the system and
// as one grant in the ledger's counter (#1352, ADR-0157)
it("creating a workspace counts its Trial: one plan transition by the system and one grant", async () => {
  const counted = recordMetricsInMemory();
  const deps = makeTestDeps();
  const app = createApp(deps);
  await personWithWorkspace(app, deps, alice, "Acme");

  expect((await counted("agora.billing.plan.transition.count")).flatMap((metric) => metric.points)).toEqual([
    {
      attributes: { "agora.billing.plan.transition.source": "system", "agora.billing.plan.status": "trial" },
      value: 1,
    },
  ]);
  expect((await counted("agora.credit.entry.count")).flatMap((metric) => metric.points)).toEqual([
    { attributes: { "agora.credit.entry.kind": "grant" }, value: 1 },
  ]);
});
