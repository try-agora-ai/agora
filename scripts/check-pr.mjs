// Runs, before the pull request is opened, the checks that CI runs against it: the branches it comes
// from and goes to, the format of the description, its size, the test protection, the new dependencies and the
// commit subjects. The base is `origin/development` unless `--base <ref>` says otherwise.
//
// Usage: node scripts/check-pr.mjs <pr-description-file> [--base <ref>]
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [bodyFile, ...rest] = process.argv.slice(2);
if (!bodyFile || bodyFile.startsWith("--")) {
  console.error("Usage: node scripts/check-pr.mjs <pr-description-file> [--base <ref>]");
  process.exit(2);
}

const checks = [
  ["check-branch-flow.mjs", rest],
  ["check-pr-body.mjs", [bodyFile]],
  ["check-pr-size.mjs", [bodyFile, ...rest]],
  ["check-test-protection.mjs", [bodyFile, ...rest]],
  ["check-new-deps.mjs", [bodyFile, ...rest]],
  ["check-commits.mjs", rest],
];

// The CI event file must not win over the description file given on the command line.
const env = { ...process.env, GITHUB_EVENT_PATH: "" };
let failed = 0;
for (const [script, args] of checks) {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], {
    stdio: "inherit",
    env,
  });
  if (result.status !== 0) failed += 1;
}
process.exit(failed === 0 ? 0 : 1);
