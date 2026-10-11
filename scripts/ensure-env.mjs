// Makes sure the local .env has every variable of .env.example.
// Creates the file if it does not exist and appends the missing ones; never changes a value already set.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";

const root = new URL("../", import.meta.url);
const examplePath = new URL(".env.example", root);
const envPath = new URL(".env", root);

export function ensureEnv() {
  const example = readFileSync(examplePath, "utf8");
  if (!existsSync(envPath)) {
    writeFileSync(envPath, example);
    console.log("[env] .env created from .env.example");
    return;
  }
  const current = readFileSync(envPath, "utf8");
  const defined = parseEnv(current);
  const missing = Object.entries(parseEnv(example)).filter(([name]) => !(name in defined));
  if (missing.length === 0) return;
  const lines = missing.map(([name, value]) => `${name}=${value}`);
  const separator = current.endsWith("\n") ? "" : "\n";
  writeFileSync(envPath, `${current}${separator}\n# Added from .env.example\n${lines.join("\n")}\n`);
  console.log(`[env] variables added to .env: ${missing.map(([name]) => name).join(", ")}`);
}

if (import.meta.main) ensureEnv();
