import { findWorkspaceFeatures } from "@agora/domain";
import { makeTestDeps, ownerOfNewWorkspace } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { runWorkspaceFeaturesCommand, USAGE } from "./workspace-features-command.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

// fails if: the operator cannot turn a feature on and off for one workspace without a deploy (ADR-0132)
it("the operator turns a feature on, lists it and turns it off for one workspace", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const workspace = `workspace_${acme.auth.workspaceId}`;

  expect(await runWorkspaceFeaturesCommand(deps, ["on", workspace, "subscription_models"])).toEqual({
    ok: true,
    output: `subscription_models on for ${workspace}`,
  });
  expect(await runWorkspaceFeaturesCommand(deps, ["on", workspace, "subscription_models"])).toEqual({
    ok: true,
    output: `subscription_models was already on for ${workspace}`,
  });
  expect(await runWorkspaceFeaturesCommand(deps, ["list", workspace])).toEqual({
    ok: true,
    output: "subscription_models",
  });
  expect(await findWorkspaceFeatures(deps, globex.auth)).toEqual({ enabledFeatures: [] });

  expect(await runWorkspaceFeaturesCommand(deps, ["off", workspace, "subscription_models"])).toEqual({
    ok: true,
    output: `subscription_models off for ${workspace}`,
  });
  expect(await runWorkspaceFeaturesCommand(deps, ["off", workspace, "subscription_models"])).toEqual({
    ok: true,
    output: `subscription_models was already off for ${workspace}`,
  });
  expect(await runWorkspaceFeaturesCommand(deps, ["list", workspace])).toEqual({ ok: true, output: "" });
});

// fails if: the command says it turned on, off or listed the features of a workspace that does not exist (ADR-0132)
it("a workspace that does not exist is refused", async () => {
  const deps = makeTestDeps();
  const missing = "workspace_0199a000-0000-7000-8000-000000000000";

  for (const args of [
    ["on", missing, "subscription_models"],
    ["off", missing, "subscription_models"],
    ["list", missing],
  ]) {
    expect(await runWorkspaceFeaturesCommand(deps, args)).toEqual({ ok: false, output: `no workspace ${missing}` });
  }
});

// fails if: a mistyped command or a feature outside the closed list changes something (ADR-0132)
it.each([
  [[]],
  [["on"]],
  [["on", "workspace_0199a000-0000-7000-8000-000000000000"]],
  [["on", "0199a000-0000-7000-8000-000000000000", "subscription_models"]],
  [["on", "workspace_0199a000-0000-7000-8000-000000000000", "billing"]],
  [["list"]],
  [["drop", "workspace_0199a000-0000-7000-8000-000000000000", "subscription_models"]],
])("%j shows the usage", async (args) => {
  const deps = makeTestDeps();

  expect(await runWorkspaceFeaturesCommand(deps, args)).toEqual({ ok: false, output: USAGE });
});
