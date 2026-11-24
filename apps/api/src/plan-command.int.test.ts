import { makeTestDeps, ownerOfNewWorkspace } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { runCreditsCommand } from "./credits-command.ts";
import { runPlanCommand, USAGE } from "./plan-command.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const NOW = new Date("2027-01-10T09:00:00Z");

// fails if: the operator cannot set and read a workspace's plan, setting it again grants twice, or who set it is not
// recorded (issue #1325)
it("the operator sets a plan once, grants its cycle once and reads it back with who set it", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const workspace = `workspace_${acme.auth.workspaceId}`;

  expect(await runPlanCommand(deps, ["show", workspace])).toEqual({
    ok: true,
    output: "internal (active), no cycle, no limits\nno changes",
  });
  expect(await runPlanCommand(deps, ["set", workspace, "starter", "--by", "gabriel"])).toEqual({
    ok: true,
    output: `${workspace} is on starter (active) until 2027-02-10; granted 10000 credits`,
  });
  expect(await runPlanCommand(deps, ["set", workspace, "starter", "--by", "gabriel"])).toEqual({
    ok: true,
    output: `${workspace} is already on starter (active) until 2027-02-10; nothing granted`,
  });

  expect(await runPlanCommand(deps, ["show", workspace])).toEqual({
    ok: true,
    output: [
      "starter (active), cycle 2027-01-10 to 2027-02-10",
      "limits: files 10 GB, knowledge 100000 chunks, every model",
      "2027-01-10 none -> starter by operator:gabriel",
    ].join("\n"),
  });
  expect(await runCreditsCommand(deps, ["list", workspace])).toEqual({
    ok: true,
    output: [
      "available 10000, reserved 0",
      "plan_monthly 10000 of 10000, expires 2027-02-10, by operator:gabriel on 2027-01-10",
    ].join("\n"),
  });
  expect(await runPlanCommand(deps, ["show", `workspace_${globex.auth.workspaceId}`])).toEqual({
    ok: true,
    output: "internal (active), no cycle, no limits\nno changes",
  });
});

// fails if: the Trial's models are not shown, so the operator cannot tell why an agent stopped (issue #1325)
it("show lists the models a Trial allows", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const workspace = `workspace_${acme.auth.workspaceId}`;
  await runPlanCommand(deps, ["set", workspace, "trial", "--by", "gabriel"]);

  expect((await runPlanCommand(deps, ["show", workspace])).output.split("\n").slice(0, 2)).toEqual([
    "trial (trial), cycle 2027-01-10 to 2027-02-09",
    "limits: files 1 GB, knowledge 10000 chunks, models gpt-6-luna, claude-haiku-5-5, deepseek-flash",
  ]);
});

// fails if: a mistyped command, plan, operator or workspace changes a plan instead of being refused (issue #1325)
it.each<[string, string[]]>([
  ["no command", []],
  ["an unknown command", ["drop", "workspace_0195f0a0-0000-7000-8000-000000000000"]],
  ["an unknown plan", ["set", "workspace_0195f0a0-0000-7000-8000-000000000000", "gold", "--by", "gabriel"]],
  ["no operator", ["set", "workspace_0195f0a0-0000-7000-8000-000000000000", "starter"]],
  ["an email as the operator", ["set", "workspace_0195f0a0-0000-7000-8000-000000000000", "starter", "--by", "a@b.c"]],
  ["a bare id", ["show", "0195f0a0-0000-7000-8000-000000000000"]],
  ["show with a flag", ["show", "workspace_0195f0a0-0000-7000-8000-000000000000", "--by", "gabriel"]],
])("refuses %s with the usage", async (_name, args) => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  expect(await runPlanCommand(deps, args)).toEqual({ ok: false, output: USAGE });
});

// fails if: a workspace that does not exist is reported as set or shown (issue #1325)
it("a workspace that does not exist is said so", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const ghost = "workspace_0195f0a0-0000-7000-8000-000000000000";

  expect(await runPlanCommand(deps, ["set", ghost, "starter", "--by", "gabriel"])).toEqual({
    ok: false,
    output: `no workspace ${ghost}`,
  });
  expect(await runPlanCommand(deps, ["show", ghost])).toEqual({ ok: false, output: `no workspace ${ghost}` });
});
