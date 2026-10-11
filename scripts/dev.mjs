// Comando único de desenvolvimento: .env, Postgres e Redis, migrations, API e web.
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
    console.error(`[dev] falhou: ${command} ${args.join(" ")}`);
    process.exit(result.status ?? 1);
  }
}

ensureEnv();
// Variáveis já definidas no ambiente têm precedência sobre o arquivo.
if (existsSync(envFile)) process.loadEnvFile(envFile);

run("docker", ["compose", "up", "-d", "--wait", "postgres", "redis"]);
run("pnpm", ["db:migrate"]);

supervise(
  ["@agora/api", "@agora/web"].map((name) => ({ name, command: "pnpm", args: ["--filter", name, "dev"] })),
  // `kill` no `pnpm dev` atinge o pnpm, que morre sem avisar este processo: por isso ele é vigiado.
  { cwd: root, watchPids: launcherChain() },
);
