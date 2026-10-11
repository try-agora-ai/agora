// Comando único de desenvolvimento: .env, Postgres e Redis, migrations, API e web.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ensureEnv } from "./ensure-env.mjs";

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

const children = ["@agora/api", "@agora/web"].map((name) =>
  spawn("pnpm", ["--filter", name, "dev"], { cwd: root, stdio: "inherit" }),
);

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  process.exitCode = code;
}

for (const child of children) child.on("exit", (code) => stop(code ?? 0));
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
