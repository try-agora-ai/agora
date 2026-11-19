import { MeResponse, Problem, SignInPeopleResponse, toPublicId } from "@agora/contracts";
import { createWorkspaceWithDefaultRoom, resolveViewer } from "@agora/domain";
import { cookiesOf, makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

/** The API of `DEV_SIGN_IN=true`, with Ana as the Owner of Acme. */
async function withAna() {
  const deps = makeTestDeps({}, { directSignIn: true });
  const direct = deps.identity.directSignIn;
  if (!direct) throw new Error("the development identity offers no direct sign-in");
  const { userId } = await direct.createPerson({ name: "Ana Lima", email: "ana@acme.test" });
  const opened = await direct.signInAs(new Request("http://api.test/"), { userId, returnTo: "/" }, deps.logger);
  if (!opened) throw new Error("the sign-in as Ana opened no session");
  const viewer = await resolveViewer(deps, new Headers({ cookie: cookiesOf(opened) }));
  if (!viewer) throw new Error("the session of Ana is not signed in");
  const created = await createWorkspaceWithDefaultRoom(deps, viewer, { name: "Acme" });
  if (!created.ok) throw new Error(created.error.code);
  return { app: createApp(deps), ana: toPublicId("user", userId), acme: toPublicId("workspace", created.value.id) };
}

// fails if: the sign-in page has no list of people to offer, or the list exposes database ids
it("lists the people one can sign in as, with their workspace", async () => {
  const { app, ana } = await withAna();

  const body = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);

  expect(body).toEqual({ people: [{ id: ana, name: "Ana Lima", email: "ana@acme.test", workspaceName: "Acme" }] });
});

// fails if: signing in as a person does not lead to the home of their workspace
it("signing in as a person lands on the page asked for, signed in their workspace", async () => {
  const { app, ana, acme } = await withAna();

  const response = await app.request(`/auth/sign-in-as/${ana}?returnTo=${encodeURIComponent("/")}`);

  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/");
  const me = await expectJson(await app.request("/me", { headers: { cookie: cookiesOf(response) } }), 200, MeResponse);
  expect(me).toEqual({
    user: { id: ana, name: "Ana Lima", email: "ana@acme.test", photoVersion: null },
    // The slug of a created workspace ends in a random suffix (#9).
    workspace: {
      id: acme,
      name: "Acme",
      slug: expect.stringMatching(/^acme-[0-9a-f]{6}$/),
      role: "owner",
      canCreateSkills: true,
    },
  });
});

// fails if: a person nobody created can be signed in as, or the answer differs from a missing route
it("signing in as a person who does not exist answers 404", async () => {
  const { app } = await withAna();

  const response = await app.request("/auth/sign-in-as/user_0190f5a8-0000-7000-8000-000000000000");

  await expectJson(response, 404, Problem);
  expect(cookiesOf(response)).toBe("");
});

// fails if: the sign-in can send the browser to another site afterwards
it.each([
  { name: "a protocol-relative address", returnTo: "//evil.example" },
  { name: "a backslash address", returnTo: "/\\evil.example" },
  { name: "a tab between the slashes", returnTo: "/\t/evil.example" },
  { name: "a newline between the slashes", returnTo: "/\n/evil.example" },
  { name: "a scheme without slashes", returnTo: "https:evil.example" },
])("refuses a returnTo with $name", async ({ returnTo }) => {
  const { app, ana } = await withAna();

  const response = await app.request(`/auth/sign-in-as/${ana}?returnTo=${encodeURIComponent(returnTo)}`);

  await expectJson(response, 400, Problem);
});

// fails if: the API of production lists people or lets anyone sign in as them
it("with the identity of Google and Microsoft both routes answer 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);

  const people = await app.request("/auth/people");
  const signIn = await app.request("/auth/sign-in-as/user_0190f5a8-0000-7000-8000-000000000000");

  expect((await expectJson(people, 404, Problem)).code).toBe("not_found");
  expect((await expectJson(signIn, 404, Problem)).code).toBe("not_found");
  expect(cookiesOf(signIn)).toBe("");
});

// fails if: the API of production reveals the route exists by validating what it is sent
it("with the identity of Google and Microsoft an invalid sign-in-as still answers 404", async () => {
  const app = createApp(makeTestDeps());

  const response = await app.request(`/auth/sign-in-as/not-an-id?returnTo=${encodeURIComponent("//evil.example")}`);

  expect((await expectJson(response, 404, Problem)).code).toBe("not_found");
});
