import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { expect, it } from "vitest";
import { WORKSPACE_FEATURES } from "../policy/index.ts";
import { workspaceFeature } from "./identity.schema.ts";

// fails if: a feature is added to the closed list and not to the database's check, or the other way round (ADR-0132)
it("the database's check names the features of the closed list", () => {
  const check = getTableConfig(workspaceFeature).checks.find((each) => each.name === "workspace_feature_feature_check");
  const text = check ? new PgDialect().sqlToQuery(check.value).sql : "";
  // Every SQL string literal of the check, whatever it holds (`billing_v2`, a typo with a capital).
  const named = [...text.matchAll(/'((?:[^']|'')*)'/g)].map((match) => match[1]);

  expect(named).toEqual([...WORKSPACE_FEATURES]);
});
