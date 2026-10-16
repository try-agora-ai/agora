import { resolveViewer } from "../modules/identity/resolve-viewer.ts";
import { createWorkspaceWithDefaultRoom } from "../modules/rooms/create-workspace-with-default-room.ts";
import type { AuthContext, WorkspaceRole } from "../platform/auth-context.ts";
import type { makeTestDeps } from "./deps.ts";
import type { FakeAccount } from "./fakes/oauth-providers.ts";
import { joinWorkspace } from "./join-workspace.ts";
import { signIn } from "./sign-in.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

/** A signed-in person acting in a workspace: the browser's headers and the checked `AuthContext`. */
export type Person = { headers: Headers; auth: AuthContext };

async function actingAs(deps: TestDeps, headers: Headers): Promise<Person> {
  const auth = (await resolveViewer(deps, headers))?.auth;
  if (!auth) throw new Error("the person acts in no workspace");
  return { headers, auth };
}

/** A person signs in with Google and creates a workspace, of which they are the Owner, with its default Room. */
export async function ownerOfNewWorkspace(deps: TestDeps, account: FakeAccount, name = "Acme"): Promise<Person> {
  const headers = await signIn(deps, "google", account);
  const viewer = await resolveViewer(deps, headers);
  if (!viewer) throw new Error("no viewer after signing in");
  const created = await createWorkspaceWithDefaultRoom(deps, viewer, { name });
  if (!created.ok) throw new Error(created.error.code);
  return actingAs(deps, headers);
}

/** A person signs in with Google and is put in `workspaceId` with `role`. */
export async function personIn(
  deps: TestDeps,
  workspaceId: string,
  account: FakeAccount,
  role: WorkspaceRole,
): Promise<Person> {
  const headers = await signIn(deps, "google", account);
  await joinWorkspace(deps, headers, workspaceId, role);
  return actingAs(deps, headers);
}
