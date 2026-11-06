import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinWorkspace } from "../../testing/join-workspace.ts";
import { signIn } from "../../testing/sign-in.ts";
import { testWorker } from "../../testing/worker.ts";
import { createWorkspaceWithDefaultRoom } from "../library/index.ts";
import { getWorkspace } from "./get-workspace.ts";
import { resolveViewer } from "./resolve-viewer.ts";

const ada = { subject: "google-ada", email: "ada@example.com", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@example.com", name: "Grace" };

async function owner(deps: ReturnType<typeof makeTestDeps>, account: typeof ada, name: string) {
  const headers = await signIn(deps, "google", account);
  const viewer = await resolveViewer(deps, headers);
  if (!viewer) throw new Error("no viewer after signing in");
  const created = await createWorkspaceWithDefaultRoom(deps, viewer, { name });
  if (!created.ok) throw new Error(created.error.code);
  return { headers, workspace: created.value };
}

// fails if: the session's workspace is trusted without checking that the person still belongs to it
it("a session whose person no longer belongs to its workspace acts in no workspace", async () => {
  const deps = makeTestDeps();
  const { headers, workspace } = await owner(deps, ada, "Acme");
  // Another Owner stays: the database refuses to leave the workspace without one (ADR-0026).
  await joinWorkspace(deps, await signIn(deps, "google", grace), workspace.id, "owner");
  const adaId = (await resolveViewer(deps, headers))?.user.id;

  await testWorker().db.$client.query(
    "update workspace_member set status = 'removed', removed_at = now() where user_id = $1",
    [adaId],
  );

  const viewer = await resolveViewer(deps, headers);
  expect(viewer?.user.name).toBe("Ada");
  expect(viewer?.auth).toBeNull();
});

// fails if: a session opened before the workspace existed stays on the first access after it is created elsewhere
it("a session opened before the workspace was created in another one acts in that workspace", async () => {
  const deps = makeTestDeps();
  const earlier = await signIn(deps, "google", ada);
  const acme = await owner(deps, ada, "Acme");

  const viewer = await resolveViewer(deps, earlier);

  expect(viewer?.auth).toEqual({ userId: expect.any(String), workspaceId: acme.workspace.id, role: "owner" });
});

// fails if: the membership found for the session's workspace may belong to someone else in it
it("a session pointing at a workspace its person never joined acts in no workspace", async () => {
  const deps = makeTestDeps();
  const acme = await owner(deps, ada, "Acme");
  const graceHeaders = await signIn(deps, "google", grace);
  const graceId = (await resolveViewer(deps, graceHeaders))?.user.id;

  await testWorker().db.$client.query("update session set active_workspace_id = $1 where user_id = $2", [
    acme.workspace.id,
    graceId,
  ]);

  const viewer = await resolveViewer(deps, graceHeaders);
  expect(viewer?.user.name).toBe("Grace");
  expect(viewer?.auth).toBeNull();
});

// fails if: the use case reads a workspace of another person; two workspaces, each sees only its own
it("each Owner gets their own workspace and workspace_not_found for the other one", async () => {
  const deps = makeTestDeps();
  const acme = await owner(deps, ada, "Acme");
  const globex = await owner(deps, grace, "Globex");
  const adaAuth = (await resolveViewer(deps, acme.headers))?.auth;
  const graceAuth = (await resolveViewer(deps, globex.headers))?.auth;
  if (!adaAuth || !graceAuth) throw new Error("both people must act in their workspace");

  expect(await getWorkspace(deps, adaAuth, acme.workspace.id)).toEqual({ ok: true, value: acme.workspace });
  expect(await getWorkspace(deps, adaAuth, globex.workspace.id)).toEqual({
    ok: false,
    error: { code: "workspace_not_found" },
  });
  expect(await getWorkspace(deps, graceAuth, acme.workspace.id)).toEqual({
    ok: false,
    error: { code: "workspace_not_found" },
  });
  expect(adaAuth).toEqual({ userId: expect.any(String), workspaceId: acme.workspace.id, role: "owner" });
});

// fails if: a blank name reaches the identity provider when the use case is called without the HTTP contract
it("createWorkspace refuses a blank name without creating anything", async () => {
  const deps = makeTestDeps();
  const headers = await signIn(deps, "google", ada);
  const viewer = await resolveViewer(deps, headers);
  if (!viewer) throw new Error("no viewer after signing in");

  const result = await createWorkspaceWithDefaultRoom(deps, viewer, { name: "  \t " });

  expect(result).toEqual({ ok: false, error: { code: "workspace_name_required" } });
  expect((await resolveViewer(deps, headers))?.auth).toBeNull();
});
