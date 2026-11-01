import { expect, it } from "vitest";
import { resolveViewer } from "../modules/identity/resolve-viewer.ts";
import { directSignInOf, makeTestDeps } from "./deps.ts";
import { ownerOfNewWorkspace, personIn } from "./people.ts";
import { signIn } from "./sign-in.ts";

// #549: the people of a test are written by the login library without the OAuth round trip, and their `AuthContext`
// is not read back from their session: these tests hold the two to each other.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };

// fails if: the session of the Owner is not signed, acts in no workspace or in another, or the person is not who
// they are at the login
it("the Owner of a new workspace acts in it through their session, as the person the login knows", async () => {
  const deps = makeTestDeps();

  const owner = await ownerOfNewWorkspace(deps, ada, "Acme");

  const viewer = await resolveViewer(deps, owner.headers);
  expect(viewer?.auth).toEqual(owner.auth);
  expect(owner.auth.role).toBe("owner");
  expect([viewer?.user.name, viewer?.user.email, viewer?.user.emailVerified]).toEqual(["Ada", "ada@acme.test", true]);
  expect(owner.headers.get("origin")).toBe(deps.webOrigin);
});

// fails if: a person put in a workspace acts elsewhere, with another role, or a person the login already knows is
// written again instead of reused
it("a person put in a workspace acts in it with their role, and one who signed in before is the same person", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const before = await deps.identity.readSession(await signIn(deps, "google", bea));

  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");

  expect((await resolveViewer(deps, member.headers))?.auth).toEqual(member.auth);
  expect(member.auth).toEqual({ userId: before?.user.id, workspaceId: owner.auth.workspaceId, role: "member" });
});

// fails if: each person of a test builds the login library again, which costs what the helpers are there to save
it("the people of a test share one login library, also through a copy of the test's dependencies", () => {
  const deps = makeTestDeps();

  expect(directSignInOf({ ...deps })).toBe(directSignInOf(deps));
  expect(directSignInOf(makeTestDeps())).not.toBe(directSignInOf(deps));
});
