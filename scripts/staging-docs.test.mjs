import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// fails if: the staging setup omits the API from any Temporal Cloud variable's consumers
test("the staging setup configures all Temporal Cloud variables for the API", () => {
  const staging = readFileSync(new URL("../docs/staging.md", import.meta.url), "utf8");
  const rows = staging.split("\n").filter((line) => line.startsWith("|"));

  for (const variable of ["TEMPORAL_ADDRESS", "TEMPORAL_NAMESPACE", "TEMPORAL_API_KEY"]) {
    const apiRows = rows.filter((row) => row.split("|")[1].includes("`api`"));
    assert.ok(
      apiRows.some((row) => row.split("|")[2].includes(`\`${variable}\``)),
      `The staging setup must list api as a consumer of ${variable}`,
    );
  }
});
