// Single development command: .env, Postgres, Redis and Temporal, migrations, API, web and the run worker.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ensureEnv } from "./ensure-env.mjs";
import { launcherChain, supervise } from "./supervise.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const envFile = fileURLToPath(new URL("../.env", import.meta.url));

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`[dev] failed: ${command} ${args.join(" ")}. Fix the error above and run \`bun run dev\` again.`);
    process.exit(result.status ?? 1);
  }
}

ensureEnv();
// Variables already set in the environment take precedence over the file.
if (existsSync(envFile)) process.loadEnvFile(envFile);

run("docker", ["compose", "up", "-d", "--wait", "postgres", "redis", "temporal"]);
// Only here may the migrations create a missing database (#28): an old volume, or one whose init script did not run.
run("bun", ["run", "db:migrate", "--create-database"]);
// The sign-in without a provider (#133) comes with the sample people to sign in as; the seed runs once.
if (process.env.DEV_SIGN_IN === "true") run("bun", ["run", "db:seed"]);

supervise(
  // `--cwd` and not `--filter`: `--filter` runs the script under Bun's multi-package runner, which prefixes every
  // line and adds status lines of its own.
  [
    { name: "@agora/api", dir: "apps/api" },
    { name: "@agora/web", dir: "apps/web" },
    { name: "@agora/run-worker", dir: "apps/run-worker" },
  ].map(({ name, dir }) => ({ name, command: "bun", args: ["run", "--cwd", dir, "dev"] })),
  // `kill -9` on `bun run dev` ends Bun without a word to this process: that is why it is watched.
  { cwd: root, watchPids: launcherChain() },
);
