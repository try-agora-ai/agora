import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
const guide = readFileSync(new URL("../docs/DEVELOPMENT.md", import.meta.url), "utf8");

const names = example
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line !== "" && !line.startsWith("#"))
  .map((line) => line.slice(0, line.indexOf("=")));

/** The rows of the guide's configuration table: the variables of the first cell, who uses it and if it is required. */
const configurationRows = guide
  .split("\n")
  .filter((line) => line.startsWith("| `"))
  .map((line) => {
    const [variables = "", user = "", required = ""] = line
      .split("|")
      .slice(1)
      .map((cell) => cell.trim());
    return { variables: [...variables.matchAll(/`([A-Z0-9_]+)`/g)].map((match) => match[1]), user, required };
  });

// fails if: a variable is declared twice, so a value edited in the first line is silently replaced by the second
test(".env.example declares each variable once", () => {
  const repeated = names.filter((name, index) => names.indexOf(name) !== index);

  assert.deepEqual(repeated, []);
});

// fails if: a variable is added to .env.example without saying in the guide who uses it and whether it is required
test("the guide's configuration table describes every variable of .env.example", () => {
  const documented = configurationRows.flatMap((row) => row.variables);

  assert.deepEqual(
    names.filter((name) => !documented.includes(name)),
    [],
  );
});

// fails if: the guide's command to run the API image leaves out a variable the API refuses to start without
test("the guide's command for the API image names every variable the API requires", () => {
  const command = guide.split("\n").find((line) => line.startsWith("docker run -p 3000:3000")) ?? "";
  const required = configurationRows
    .filter((row) => row.user === "API" && row.required === "sim")
    .flatMap((row) => row.variables);

  assert.notDeepEqual(required, []);
  assert.deepEqual(
    required.filter((name) => !command.includes(`-e ${name}=`)),
    [],
  );
});
