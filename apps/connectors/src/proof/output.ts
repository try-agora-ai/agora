import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { withVariable } from "./oauth-login.ts";
import { Report } from "./report.ts";
import type { Secrets } from "./secrets.ts";

// #260: the only way the proof's commands write, to the terminal or to a file: whatever a check, a provider or an error
// put in the text, it leaves cleaned of the run's secrets (`Secrets.clean`). A test fails on any other write.

/**
 * Writes `text` to the terminal or to a file, without any of `secrets`. A `Report` is written as it is: it holds no
 * value, only checked names and types and free text already cleaned (`renderReport`), and the cleaning would eat them.
 */
export function emit(secrets: Secrets, to: "stdout" | "stderr" | { file: string }, text: string | Report): void {
  const cleaned = text instanceof Report ? text.markdown : secrets.clean(text);
  if (to === "stdout") process.stdout.write(cleaned);
  else if (to === "stderr") process.stderr.write(cleaned);
  else writeFileSync(to.file, cleaned);
}

/**
 * The one way out of a command for any error it did not catch, thrown or rejected, from its first line on: a message of
 * its own, by `emit`, and exit code 1. Nothing of the error is told, neither its text, its stack nor its `cause`: an HTTP
 * client's error carries what the other side sent (the headers of a broken answer, which may echo a secret), and a
 * secret the registry never learned would leave uncleaned.
 */
export function stopOnAnyError(secrets: Secrets): void {
  const stop = () => {
    emit(
      secrets,
      "stderr",
      "The command stopped on an error it did not expect. Nothing of the error is told, as it may hold a secret.\n",
    );
    process.exit(1);
  };
  // A rejection of the module's top-level `await` arrives as an uncaught exception.
  process.on("uncaughtException", stop);
  process.on("unhandledRejection", stop);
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
