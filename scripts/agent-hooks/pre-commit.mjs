#!/usr/bin/env node
import { git } from "./run.mjs";
import { stagedSecrets } from "./secrets.mjs";

// ADR-0087: the guard sees `git add x && git commit` before the add has run, so the index is only final here.
const findings = stagedSecrets(process.cwd(), git);
if (findings.length) {
  const places = findings.map(({ file, line, kind }) => `  ${file}:${line} (${kind})`).join("\n");
  process.stderr.write(
    `Commit refused: what looks like a secret is staged:\n${places}\nRight way: move the value to an environment variable or to \`.env\`, which git ignores. A fake value in a test is built at run time.\n`,
  );
  process.exitCode = 1;
}
