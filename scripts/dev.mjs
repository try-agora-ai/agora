// Single development command: .env, Postgres and Redis, migrations, API and web.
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
    console.error(`[dev] failed: ${command} ${args.join(" ")}. Fix the error above and run \`pnpm dev\` again.`);
    process.exit(result.status ?? 1);
  }
}

ensureEnv();
// Variables already set in the environment take precedence over the file.
if (existsSync(envFile)) process.loadEnvFile(envFile);

run("docker", ["compose", "up", "-d", "--wait", "postgres", "redis"]);
run("pnpm", ["db:migrate"]);

supervise(
  ["@agora/api", "@agora/web"].map((name) => ({ name, command: "pnpm", args: ["--filter", name, "dev"] })),
  // `kill` on `pnpm dev` hits pnpm, which dies without telling this process: that is why it is watched.
  { cwd: root, watchPids: launcherChain() },
);
