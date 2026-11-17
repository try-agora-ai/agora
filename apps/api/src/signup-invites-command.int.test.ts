import { joinWaitlist } from "@agora/domain";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { runSignupInvitesCommand, USAGE } from "./signup-invites-command.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

// fails if: the operator cannot issue, list and revoke a sign-up invite without a deploy (#1074)
it("the operator issues, lists, renews and revokes a sign-up invite", async () => {
  const deps = makeTestDeps({ signUp: "invite" });

  expect(await runSignupInvitesCommand(deps, ["invite", "Ada@Acme.test", "--days", "7"])).toEqual({
    ok: true,
    output: "issued ada@acme.test until 2026-01-08 (emailed)",
  });
  expect(await runSignupInvitesCommand(deps, ["invite", "ada@acme.test"])).toEqual({
    ok: true,
    output: "renewed ada@acme.test until 2026-01-15 (emailed)",
  });
  expect(await runSignupInvitesCommand(deps, ["list"])).toEqual({
    ok: true,
    output: "ada@acme.test\tpending\t2026-01-15",
  });
  expect(await runSignupInvitesCommand(deps, ["revoke", "ada@acme.test"])).toEqual({
    ok: true,
    output: "revoked ada@acme.test",
  });
  expect(await runSignupInvitesCommand(deps, ["revoke", "ada@acme.test"])).toEqual({
    ok: false,
    output: "no pending invite for ada@acme.test",
  });
});

// fails if: the operator cannot read who asked for a sign-up invite (#1074)
it("the operator reads the waitlist", async () => {
  const deps = makeTestDeps({ signUp: "invite" });
  const session = await signIn(deps, "google", ada);
  const viewer = await deps.identity.readSession(session);
  if (!viewer) throw new Error("no session");
  await joinWaitlist(deps, { user: viewer.user, auth: null });

  expect(await runSignupInvitesCommand(deps, ["waitlist"])).toEqual({
    ok: true,
    output: "ada@acme.test\tAda\t2026-01-01",
  });
});

// fails if: a mistyped command does something instead of showing how to use it (#1074)
it.each([[[]], [["invite"]], [["invite", "not-an-email"]], [["invite", "a@b.test", "--days", "0"]], [["drop"]]])(
  "%j shows the usage",
  async (args) => {
    const deps = makeTestDeps({ signUp: "invite" });

    expect(await runSignupInvitesCommand(deps, args)).toEqual({ ok: false, output: USAGE });
    expect(await runSignupInvitesCommand(deps, ["list"])).toEqual({ ok: true, output: "" });
  },
);
