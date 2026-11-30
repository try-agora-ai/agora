import { SignInPeopleResponse } from "@agora/contracts";
import { makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "./app.ts";
import { seedSignUpDemoData } from "./signup-demo-data.ts";
import { expectJson } from "./testing/expect-json.ts";

// fails if: the newcomers of the open sign-up walkthrough are missing, belong to a workspace, or a second run writes
// them again (#1413)
it("writes the three newcomers without a workspace, once", async () => {
  const deps = makeTestDeps({}, { directSignIn: true });
  const app = createApp(deps);

  await seedSignUpDemoData(deps);
  await seedSignUpDemoData(deps);

  const { people } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);
  expect(people.map(({ name, email, workspaceName }) => ({ name, email, workspaceName }))).toEqual([
    { name: "Nora Novak", email: "nora@newcomer.test", workspaceName: null },
    { name: "Otto Ortiz", email: "otto@newcomer.test", workspaceName: null },
    { name: "Paula Pires", email: "paula@newcomer.test", workspaceName: null },
  ]);
});
