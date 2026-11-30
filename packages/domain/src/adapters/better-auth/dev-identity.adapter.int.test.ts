import { expect, it } from "vitest";
import { resolveViewer } from "../../modules/identity/index.ts";
import { createWorkspaceWithDefaultRoom } from "../../modules/library/index.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { cookiesOf } from "../../testing/sign-in.ts";

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const request = () => new Request("http://api.test/auth/sign-in-as/x");

/** The cookie of a sign-in that must have opened a session. */
function sessionOf(response: Response | null): Headers {
  if (!response) throw new Error("the sign-in opened no session");
  return new Headers({ cookie: cookiesOf(response) });
}

/** The person of `session` creates a workspace named `name`; returns its id. */
async function workspaceOf(deps: ReturnType<typeof makeTestDeps>, session: Headers, name: string): Promise<string> {
  const viewer = await resolveViewer(deps, session);
  if (!viewer) throw new Error("the session is not signed in");
  const created = await createWorkspaceWithDefaultRoom(deps, viewer, { name });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

/** The provider with the sign-in without Google or Microsoft; the test fails loudly if it is missing. */
function devDeps() {
  const deps = makeTestDeps({}, { directSignIn: true });
  const direct = deps.identity.directSignIn;
  if (!direct) throw new Error("the development identity offers no direct sign-in");
  return { deps, direct };
}

// fails if: signing in as a person opens no session, opens it for someone else, or outside their workspace
it("signing in as a person opens their session in their workspace and goes back to returnTo", async () => {
  const { deps, direct } = devDeps();
  const { userId } = await direct.createPerson({ name: "Ana Lima", email: "ana@acme.test" });
  const first = await direct.signInAs(request(), { userId, returnTo: "/" }, deps.logger);
  const workspaceId = await workspaceOf(deps, sessionOf(first), "Acme");

  const response = await direct.signInAs(request(), { userId, returnTo: "/rooms" }, deps.logger);

  expect(response?.status).toBe(302);
  expect(response?.headers.get("location")).toBe("/rooms");
  const session = await deps.identity.readSession(sessionOf(response));
  expect(session).toEqual({
    user: { id: userId, name: "Ana Lima", email: "ana@acme.test", emailVerified: true },
    activeWorkspaceId: workspaceId,
    sessionId: expect.any(String),
  });
  expect(userId).toMatch(UUID_V7);
});

// fails if: the sign-in page cannot offer the people, or shows a person in the wrong workspace
it("lists every person with the workspace they belong to", async () => {
  const { deps, direct } = devDeps();
  const ana = await direct.createPerson({ name: "Ana Lima", email: "ana@acme.test" });
  const bruno = await direct.createPerson({ name: "Bruno Costa", email: "bruno@acme.test" });
  const carla = await direct.createPerson({ name: "Carla Dias", email: "carla@globex.test" });
  const anaSession = await direct.signInAs(request(), { userId: ana.userId, returnTo: "/" }, deps.logger);
  const workspaceId = await workspaceOf(deps, sessionOf(anaSession), "Acme");
  await direct.addToWorkspace({ userId: bruno.userId, workspaceId, role: "member" });

  expect(await direct.listPeople()).toEqual([
    { id: ana.userId, name: "Ana Lima", email: "ana@acme.test", workspaceName: "Acme" },
    { id: bruno.userId, name: "Bruno Costa", email: "bruno@acme.test", workspaceName: "Acme" },
    { id: carla.userId, name: "Carla Dias", email: "carla@globex.test", workspaceName: null },
  ]);
});

// fails if: an id nobody has opens a session
it("signing in as a person who does not exist answers null", async () => {
  const { deps, direct } = devDeps();

  const response = await direct.signInAs(
    request(),
    { userId: "0190f5a8-0000-7000-8000-000000000000", returnTo: "/" },
    deps.logger,
  );

  expect(response).toBeNull();
});

// fails if: the API starts with the sign-in without a provider and nothing in the log says so
it("creating the development identity logs a warning", () => {
  const { deps } = devDeps();

  expect(deps.logger.lines).toEqual([
    expect.objectContaining({ level: "warn", msg: "development sign-in is on: anyone can sign in as any person" }),
  ]);
});

// fails if: the identity of production offers the sign-in without a provider
it("the identity with Google and Microsoft offers no direct sign-in", () => {
  const deps = makeTestDeps();

  expect(deps.identity.directSignIn).toBeUndefined();
});
