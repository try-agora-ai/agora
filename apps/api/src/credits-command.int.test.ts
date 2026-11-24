import { makeTestDeps, ownerOfNewWorkspace } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { runCreditsCommand, USAGE } from "./credits-command.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const NOW = new Date("2026-12-01T12:00:00Z");

// fails if: the operator cannot grant, correct and read a workspace's credits, or who did it is not recorded (ADR-0146)
it("the operator grants, adjusts and lists one workspace's credits, recording who did it", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const workspace = `workspace_${acme.auth.workspaceId}`;

  expect(
    await runCreditsCommand(deps, [
      "grant",
      workspace,
      "2000",
      "--kind",
      "promotional",
      "--by",
      "gabriel",
      "--expires",
      "2026-12-31",
    ]),
  ).toEqual({
    ok: true,
    output: `granted 2000 credits to ${workspace} (promotional, expires 2026-12-31); available 2000`,
  });
  expect(await runCreditsCommand(deps, ["grant", workspace, "100.5", "--kind", "top_up", "--by", "gabriel"])).toEqual({
    ok: true,
    output: `granted 100.5 credits to ${workspace} (top_up, never expires); available 2100.5`,
  });
  expect(
    await runCreditsCommand(deps, ["adjust", workspace, "-0.25", "--by", "ana", "--reason", "double charge, #1400"]),
  ).toEqual({ ok: true, output: `adjusted ${workspace} by -0.25 credits; available 2100.25` });

  expect(await runCreditsCommand(deps, ["list", workspace])).toEqual({
    ok: true,
    output: [
      "available 2100.25, reserved 0",
      "promotional 1999.75 of 2000, expires 2026-12-31, by operator:gabriel on 2026-12-01",
      "top_up 100.5 of 100.5, never expires, by operator:gabriel on 2026-12-01",
    ].join("\n"),
  });
  expect(await runCreditsCommand(deps, ["list", `workspace_${globex.auth.workspaceId}`])).toEqual({
    ok: true,
    output: "available 0, reserved 0",
  });
});

// fails if: a correction takes the balance below zero (ADR-0146)
it("an adjustment larger than the balance is refused", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const workspace = `workspace_${acme.auth.workspaceId}`;
  await runCreditsCommand(deps, ["grant", workspace, "10", "--kind", "plan_monthly", "--by", "gabriel"]);

  expect(await runCreditsCommand(deps, ["adjust", workspace, "-11", "--by", "gabriel", "--reason", "x"])).toEqual({
    ok: false,
    output: "not enough credits: available 10",
  });
});

// fails if: the command says it granted, adjusted or listed the credits of a workspace that does not exist
it("a workspace that does not exist is refused", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const missing = "workspace_0199a000-0000-7000-8000-000000000000";

  for (const args of [
    ["grant", missing, "1", "--kind", "promotional", "--by", "gabriel"],
    ["adjust", missing, "1", "--by", "gabriel", "--reason", "x"],
    ["list", missing],
  ]) {
    expect(await runCreditsCommand(deps, args)).toEqual({ ok: false, output: `no workspace ${missing}` });
  }
});

// fails if: a mistyped command, an email as the operator, an amount finer than a millicredit or a past expiry changes
// something
it.each([
  [[]],
  [["grant", "workspace_0199a000-0000-7000-8000-000000000000", "1", "--kind", "promotional"]],
  [["grant", "workspace_0199a000-0000-7000-8000-000000000000", "1", "--kind", "promotional", "--by", "a@b.c"]],
  [["grant", "workspace_0199a000-0000-7000-8000-000000000000", "1.0001", "--kind", "promotional", "--by", "g"]],
  [["grant", "workspace_0199a000-0000-7000-8000-000000000000", "-1", "--kind", "promotional", "--by", "g"]],
  [["grant", "workspace_0199a000-0000-7000-8000-000000000000", "0", "--kind", "promotional", "--by", "g"]],
  [["grant", "workspace_0199a000-0000-7000-8000-000000000000", "1", "--kind", "operator_adjustment", "--by", "g"]],
  [["grant", "workspace_0199a000-0000-7000-8000-000000000000", "1", "--kind", "promotional", "--by", "g", "--x", "1"]],
  [
    [
      "grant",
      "workspace_0199a000-0000-7000-8000-000000000000",
      "1",
      "--kind",
      "top_up",
      "--by",
      "g",
      "--expires",
      "31/12",
    ],
  ],
  [["adjust", "workspace_0199a000-0000-7000-8000-000000000000", "-1", "--by", "g"]],
  [
    [
      "grant",
      "workspace_0199a000-0000-7000-8000-000000000000",
      "1",
      "--kind",
      "top_up",
      "--by",
      "g",
      "--expires",
      "2027-02-30",
    ],
  ],
  [["grant", "workspace_0199a000-0000-7000-8000-000000000000", "1000000000", "--kind", "top_up", "--by", "g"]],
  [["list"]],
  [["list", "0199a000-0000-7000-8000-000000000000"]],
  [["drop", "workspace_0199a000-0000-7000-8000-000000000000"]],
])("%j shows the usage", async (args) => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });

  expect(await runCreditsCommand(deps, args)).toEqual({ ok: false, output: USAGE });
});

// fails if: a grant that expired before it was made is accepted
it("an expiry in the past is refused", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const workspace = `workspace_${acme.auth.workspaceId}`;

  expect(
    await runCreditsCommand(deps, [
      "grant",
      workspace,
      "1",
      "--kind",
      "top_up",
      "--by",
      "g",
      "--expires",
      "2026-12-01",
    ]),
  ).toEqual({ ok: false, output: "--expires 2026-12-01 is not in the future" });
  expect(await runCreditsCommand(deps, ["list", workspace])).toEqual({ ok: true, output: "available 0, reserved 0" });
});
