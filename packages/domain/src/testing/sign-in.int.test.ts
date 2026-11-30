import { expect, it } from "vitest";
import type { SignInProvider } from "../ports/identity-provider.ts";
import { makeTestDeps } from "./deps.ts";
import type { FakeAccount } from "./fakes/oauth-providers.ts";
import { cookiesOf, signIn } from "./sign-in.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const nora = { subject: "google-nora", email: "nora@newcomer.test", name: "Nora" };
const otto = { subject: "google-otto", email: "otto@elsewhere.test", name: "Otto" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** The person has approved at the provider and is on the way back: the callback is still to come. */
async function approvedAtProvider(deps: TestDeps, provider: SignInProvider, account: FakeAccount) {
  const start = await deps.identity.startSignIn(
    new Request(`http://api.test/auth/sign-in/${provider}`),
    { provider, returnTo: "/" },
    deps.logger,
  );
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
  const code = deps.oauth.approve(provider, account);
  return async () => {
    const callback = await deps.identity.finishSignIn(
      new Request(`http://api.test/auth/callback/${provider}?code=${code}&state=${state}`, {
        headers: { cookie: cookiesOf(start) },
      }),
      provider,
      deps.logger,
    );
    const session = await deps.identity.readSession(new Headers({ cookie: cookiesOf(callback) }));
    return session?.user.email ?? `no session: ${callback.status} to ${callback.headers.get("location")}`;
  };
}

// fails if: the fake provider hands out a code that another person, still on the way back, already holds, so one of
// the sign-ins at once comes back with invalid_code or as someone else (#1440)
it("people signing in at once each come back with their own session, whatever the order", async () => {
  const deps = makeTestDeps();
  const noraBack = await approvedAtProvider(deps, "google", nora);
  const ottoBack = await approvedAtProvider(deps, "google", otto);

  expect(await noraBack()).toBe("nora@newcomer.test");
  const linusHeaders = await signIn(deps, "google", linus);

  expect(await ottoBack()).toBe("otto@elsewhere.test");
  expect((await deps.identity.readSession(linusHeaders))?.user.email).toBe("linus@globex.test");
});
