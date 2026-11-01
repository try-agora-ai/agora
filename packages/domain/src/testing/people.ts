import { createWorkspaceWithDefaultRoom } from "../modules/rooms/create-workspace-with-default-room.ts";
import type { AuthContext, WorkspaceRole } from "../platform/auth-context.ts";
import { directSignInOf, type makeTestDeps } from "./deps.ts";
import type { FakeAccount } from "./fakes/oauth-providers.ts";
import { memoryLogger } from "./logger.ts";
import { cookiesOf } from "./sign-in.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

/** A signed-in person acting in a workspace: the browser's headers and their `AuthContext`. */
export type Person = { headers: Headers; auth: AuthContext };

/**
 * #549: a person of the test as a login leaves them, written by the login library itself, once per email: no OAuth
 * round trip, and no reading back of the session just opened, which together cost most of a test's CPU. A person
 * belongs to one workspace at most (the unique index on `workspace_member.user_id`), so their `AuthContext` is the
 * membership written here. A test of the login itself signs in with `signIn`.
 */
async function writtenPerson(deps: TestDeps, account: FakeAccount): Promise<string> {
  const known = await deps.db.$client.query<{ id: string }>('select id from "user" where email = $1', [account.email]);
  return known.rows[0]?.id ?? (await directSignInOf(deps).createPerson(account)).userId;
}

/**
 * The browser of the person, holding a session the library opened and signed. Opened once the person belongs to their
 * workspace, the session acts in it from the start, as the library's hook decides.
 */
async function sessionOf(deps: TestDeps, userId: string): Promise<Headers> {
  const opened = await directSignInOf(deps).signInAs(
    new Request("http://api.test/"),
    { userId, returnTo: "/" },
    memoryLogger(),
  );
  if (!opened) throw new Error("sessionOf: the person was not written");
  return new Headers({ cookie: cookiesOf(opened), origin: deps.webOrigin });
}

/** A person, signed in, creates a workspace, of which they are the Owner, with its default Room. */
export async function ownerOfNewWorkspace(deps: TestDeps, account: FakeAccount, name = "Acme"): Promise<Person> {
  const userId = await writtenPerson(deps, account);
  const user = { id: userId, name: account.name, email: account.email, emailVerified: true };
  const created = await createWorkspaceWithDefaultRoom(deps, { user, auth: null }, { name });
  if (!created.ok) throw new Error(created.error.code);
  return { headers: await sessionOf(deps, userId), auth: { userId, workspaceId: created.value.id, role: "owner" } };
}

/** A person, signed in, is put in `workspaceId` with `role`, as an invite accepted would, without its email. */
export async function personIn(
  deps: TestDeps,
  workspaceId: string,
  account: FakeAccount,
  role: WorkspaceRole,
): Promise<Person> {
  const userId = await writtenPerson(deps, account);
  await deps.db.$client.query(
    "insert into workspace_member (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)",
    [workspaceId, userId, role],
  );
  return { headers: await sessionOf(deps, userId), auth: { userId, workspaceId, role } };
}
