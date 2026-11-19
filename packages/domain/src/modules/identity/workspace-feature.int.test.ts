import { expect, it } from "vitest";
import { mustExist } from "../../platform/must-exist.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { canUseFeature } from "../policy/index.ts";
import { disableWorkspaceFeature, enableWorkspaceFeature, findWorkspaceFeatures } from "./workspace-feature.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

// fails if: turning a feature on for one workspace turns it on for another (ADR-0132)
it("a feature turned on for one workspace stays off for another", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");

  expect(await enableWorkspaceFeature(deps, acme.auth, "subscription_models")).toEqual({
    ok: true,
    value: { changed: true },
  });

  expect(await findWorkspaceFeatures(deps, acme.auth)).toEqual({ enabledFeatures: ["subscription_models"] });
  expect(await findWorkspaceFeatures(deps, globex.auth)).toEqual({ enabledFeatures: [] });
  expect(canUseFeature(mustExist(await findWorkspaceFeatures(deps, acme.auth)), "subscription_models")).toBe(true);
  expect(canUseFeature(mustExist(await findWorkspaceFeatures(deps, globex.auth)), "subscription_models")).toBe(false);
});

// fails if: turning on twice duplicates or fails, turning off something off fails, or a feature turned off cannot be turned on again (ADR-0132, ADR-0024)
it("turning on and off again changes nothing the second time", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");

  const rowsOf = async () =>
    (
      await deps.db.$client.query<{ id: string; status: string; disabled: boolean }>(
        "select id, status, disabled_at is not null as disabled from workspace_feature where workspace_id = $1",
        [acme.auth.workspaceId],
      )
    ).rows;

  await enableWorkspaceFeature(deps, acme.auth, "subscription_models");
  const [first] = await rowsOf();
  expect(await enableWorkspaceFeature(deps, acme.auth, "subscription_models")).toEqual({
    ok: true,
    value: { changed: false },
  });
  expect(await findWorkspaceFeatures(deps, acme.auth)).toEqual({ enabledFeatures: ["subscription_models"] });

  expect(await disableWorkspaceFeature(deps, acme.auth, "subscription_models")).toEqual({
    ok: true,
    value: { changed: true },
  });
  expect(await disableWorkspaceFeature(deps, acme.auth, "subscription_models")).toEqual({
    ok: true,
    value: { changed: false },
  });
  expect(await findWorkspaceFeatures(deps, acme.auth)).toEqual({ enabledFeatures: [] });

  // Turning it off marks the row (ADR-0024), and turning it on again is not blocked by the mark.
  expect(await enableWorkspaceFeature(deps, acme.auth, "subscription_models")).toEqual({
    ok: true,
    value: { changed: true },
  });
  expect(await findWorkspaceFeatures(deps, acme.auth)).toEqual({ enabledFeatures: ["subscription_models"] });
  // The history: the first period closed with its date, a second row on, never the first one switched back.
  // Told apart by the first row's id, captured before turning it off: the clock is fixed, so no time orders them.
  const rows = await rowsOf();
  expect(rows).toHaveLength(2);
  expect(rows.find((row) => row.id === first?.id)).toEqual({ id: first?.id, status: "disabled", disabled: true });
  expect(rows.filter((row) => row.id !== first?.id).map(({ status, disabled }) => ({ status, disabled }))).toEqual([
    { status: "enabled", disabled: false },
  ]);
});

// fails if: the database takes a feature marked off without its date, or a date on a feature still on (ADR-0024)
it("the status and the date of turning off go together", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const insert = (status: string, disabledAt: string | null) =>
    deps.db.$client.query(
      "insert into workspace_feature (id, workspace_id, feature, status, disabled_at) values (gen_random_uuid(), $1, 'subscription_models', $2, $3)",
      [acme.auth.workspaceId, status, disabledAt],
    );

  await expect(insert("disabled", null)).rejects.toThrow(/workspace_feature_disabled_at_check/);
  await expect(insert("enabled", "2026-01-01T00:00:00Z")).rejects.toThrow(/workspace_feature_disabled_at_check/);
});

// fails if: a workspace that does not exist has its features turned on, off or read as if it existed (ADR-0132)
it("a workspace that does not exist is refused", async () => {
  const deps = makeTestDeps();

  expect(
    await enableWorkspaceFeature(deps, { workspaceId: "0199a000-0000-7000-8000-000000000000" }, "subscription_models"),
  ).toEqual({ ok: false, error: { code: "workspace_not_found" } });
  expect(
    await disableWorkspaceFeature(deps, { workspaceId: "0199a000-0000-7000-8000-000000000000" }, "subscription_models"),
  ).toEqual({ ok: false, error: { code: "workspace_not_found" } });
  expect(await findWorkspaceFeatures(deps, { workspaceId: "0199a000-0000-7000-8000-000000000000" })).toBeUndefined();
});

// fails if: the change is not logged, or the log line names a person (ADR-0132)
it("each change is logged with the workspace and the feature only", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");

  await enableWorkspaceFeature(deps, acme.auth, "subscription_models");
  await enableWorkspaceFeature(deps, acme.auth, "subscription_models");
  await disableWorkspaceFeature(deps, acme.auth, "subscription_models");

  const lines = deps.logger.lines.filter((line) => String(line.msg).startsWith("workspace feature"));
  expect(lines.map(({ msg, workspaceId, feature }) => ({ msg, workspaceId, feature }))).toEqual([
    {
      msg: "workspace feature enabled",
      workspaceId: `workspace_${acme.auth.workspaceId}`,
      feature: "subscription_models",
    },
    {
      msg: "workspace feature disabled",
      workspaceId: `workspace_${acme.auth.workspaceId}`,
      feature: "subscription_models",
    },
  ]);
  expect(JSON.stringify(lines)).not.toContain(acme.auth.userId);
  expect(JSON.stringify(lines)).not.toContain("ada@acme.test");
});
