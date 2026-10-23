import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { withVariable } from "./oauth-login.ts";
import type { Secrets } from "./secrets.ts";

// #260: the only way the proof's commands write, to the terminal or to a file: whatever a check, a provider or an error
// put in the text, it leaves cleaned of the run's secrets (`Secrets.clean`). A test fails on any other write.

/** Writes `text` to the terminal or to a file, without any of `secrets`. */
export function emit(secrets: Secrets, to: "stdout" | "stderr" | { file: string }, text: string): void {
  const cleaned = secrets.clean(text);
  if (to === "stdout") process.stdout.write(cleaned);
  else if (to === "stderr") process.stderr.write(cleaned);
  else writeFileSync(to.file, cleaned);
}

/**
 * Saves a token a login was given to the file outside of git, the one write that holds a secret on purpose: under
 * `name`, readable by the owner only.
 */
export function saveSecret(file: string, name: string, value: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, withVariable(existsSync(file) ? readFileSync(file, "utf8") : "", name, value), { mode: 0o600 });
  chmodSync(file, 0o600);
}
