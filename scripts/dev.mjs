// Single development command: .env, Postgres, Redis and Temporal, migrations, API, web and the run worker. With
// `--library` (`bun run dev:library`, #652), the Library too: Qdrant and the S3 server, the Core and the vault built
// from their Dockerfiles into containers (no Rust toolchain needed), and the Connectors from source.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { devServices, libraryRefusal } from "./dev-services.mjs";
import { ensureEnv } from "./ensure-env.mjs";
import { launcherChain, supervise } from "./supervise.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const envFile = fileURLToPath(new URL("../.env", import.meta.url));

function run(command, args, input) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
    input,
  });
  if (result.status !== 0) {
    console.error(`[dev] failed: ${command} ${args.join(" ")}. Fix the error above and run \`bun run dev\` again.`);
    process.exit(result.status ?? 1);
  }
}

const library = process.argv.includes("--library");

ensureEnv();
// Variables already set in the environment take precedence over the file.
if (existsSync(envFile)) process.loadEnvFile(envFile);

// #652: before any container, so a worktree on shared infrastructure changes nothing of it.
const refusal = library ? libraryRefusal(process.env, root) : null;
if (refusal !== null) {
  console.error(`[dev] ${refusal}`);
  process.exit(1);
}

run("docker", ["compose", "up", "-d", "--wait", "postgres", "redis", "temporal", ...(library ? ["qdrant", "s3"] : [])]);
// The first build of each takes minutes; later ones reuse Docker's cache. Each applies its own migrations on start.
if (library) {
  // The Core and the vault do not create their database, and a Postgres volume older than its init script lacks them.
  const create = ["agora_core", "agora_credentials"].map(
    (name) =>
      `SELECT 'CREATE DATABASE ${name}' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${name}')\\gexec`,
  );
  run(
    "docker",
    ["compose", "exec", "-T", "postgres", "psql", "-U", "agora", "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
    create.join("\n"),
  );
  run("docker", ["compose", "--profile", "library", "up", "-d", "--build", "--wait", "core", "credentials"]);
}
// Only here may the migrations create a missing database (#28): an old volume, or one whose init script did not run.
run("bun", ["run", "db:migrate", "--create-database"]);
// The sign-in without a provider (#133) comes with the sample people to sign in as; the seed runs once.
if (process.env.DEV_SIGN_IN === "true") run("bun", ["run", "db:seed"]);

supervise(
  devServices(process.env, { library }),
  // `kill -9` on `bun run dev` ends Bun without a word to this process: that is why it is watched.
  { cwd: root, watchPids: launcherChain() },
);
