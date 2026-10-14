// Gives a git worktree of this repository its own API and web ports, so several worktrees can run
// `pnpm dev` side by side. By default the worktree uses the Postgres and Valkey of the main checkout;
// `--own-infra` gives it containers of its own, and `--remove-infra` deletes them.
// Run it after `scripts/ensure-env.mjs`; in the main checkout it changes nothing.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { ensureEnv } from "./ensure-env.mjs";

const FIRST_PORT = { PORT: 3001, WEB_PORT: 5174, POSTGRES_PORT: 5433, REDIS_PORT: 6380 };
const SEARCH_LENGTH = 200;
const INFRA_KEYS = [
  "POSTGRES_PORT",
  "REDIS_PORT",
  "API_DATABASE_URL",
  "REDIS_URL",
  "TEST_DATABASE_ADMIN_URL",
  "TEST_REDIS_URL",
];

const URL_PORT_KEY = {
  API_DATABASE_URL: "POSTGRES_PORT",
  TEST_DATABASE_ADMIN_URL: "POSTGRES_PORT",
  REDIS_URL: "REDIS_PORT",
  TEST_REDIS_URL: "REDIS_PORT",
};

function composeProjectName(worktreeName) {
  const slug = worktreeName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^agora-wt-/, "");
  return `agora-wt-${slug}`;
}

function withPort(url, port) {
  const parsed = new URL(url);
  parsed.port = String(port);
  return parsed.toString();
}

export function planWorktreeEnv({ name, exampleEnv, mainEnv, mainComposeFile, current, reserved, isFree, ownInfra }) {
  const taken = new Set(reserved.map(Number));
  const updates = {};
  const pick = (key) => {
    const kept = Number(current[key]);
    if (current[key] && current[key] !== exampleEnv[key] && !taken.has(kept)) {
      taken.add(kept);
      return kept;
    }
    for (let port = FIRST_PORT[key]; port < FIRST_PORT[key] + SEARCH_LENGTH; port++) {
      if (!taken.has(port) && isFree(port)) {
        taken.add(port);
        return port;
      }
    }
    throw new Error(`No free port for ${key} between ${FIRST_PORT[key]} and ${FIRST_PORT[key] + SEARCH_LENGTH - 1}.`);
  };
  const api = pick("PORT");
  updates.PORT = String(api);
  updates.WEB_PORT = String(pick("WEB_PORT"));
  updates.API_ORIGIN = `http://localhost:${api}`;
  if (ownInfra) {
    updates.COMPOSE_PROJECT_NAME = composeProjectName(name);
    updates.COMPOSE_FILE = undefined;
    updates.POSTGRES_PORT = String(pick("POSTGRES_PORT"));
    updates.REDIS_PORT = String(pick("REDIS_PORT"));
    for (const [key, portKey] of Object.entries(URL_PORT_KEY)) updates[key] = withPort(mainEnv[key], updates[portKey]);
    return updates;
  }
  for (const key of INFRA_KEYS) updates[key] = mainEnv[key];
  // The same compose file as the main checkout: from another path, the bind mount of
  // docker/postgres/init changes the config hash and compose recreates the shared containers.
  updates.COMPOSE_FILE = mainComposeFile;
  updates.COMPOSE_PROJECT_NAME = undefined;
  return updates;
}

const APPENDED_HEADER = "# Set by scripts/worktree-env.mjs";

/** Rewrites the lines of the keys in `updates` (undefined removes the line); every other line stays as it was. */
export function applyEnvUpdates(text, updates) {
  const pending = new Map(Object.entries(updates));
  const written = new Set();
  const lines = [];
  for (const line of text.replace(/\n$/, "").split("\n")) {
    const key = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1];
    if (key === undefined || !(key in updates)) {
      lines.push(line);
      continue;
    }
    if (written.has(key)) continue;
    written.add(key);
    pending.delete(key);
    if (updates[key] !== undefined) lines.push(`${key}=${updates[key]}`);
  }
  const added = [...pending].filter(([, value]) => value !== undefined).map(([key, value]) => `${key}=${value}`);
  if (added.length > 0) {
    if (!lines.includes(APPENDED_HEADER)) lines.push("", APPENDED_HEADER);
    lines.push(...added);
  }
  return `${lines.join("\n")}\n`;
}

const OWN_PROJECT_PREFIX = "agora-wt-";
const PORT_KEYS = ["PORT", "WEB_PORT", "POSTGRES_PORT", "REDIS_PORT"];

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const readEnv = (file) => (existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : undefined);

/** False only when another program holds the port; a host without IPv6 does not make every port look busy. */
function canListen(port, host) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", (error) => resolve(error.code !== "EADDRINUSE" && error.code !== "EACCES"));
    server.listen({ port, host }, () => server.close(() => resolve(true)));
  });
}

/** Ports in the search ranges that some program is already listening on, on IPv4 or IPv6. */
async function busyPorts() {
  const candidates = Object.values(FIRST_PORT).flatMap((first) =>
    Array.from({ length: SEARCH_LENGTH }, (_, i) => first + i),
  );
  const busy = new Set();
  await Promise.all(
    candidates.map(async (port) => {
      if (!(await canListen(port, "0.0.0.0")) || !(await canListen(port, "::"))) busy.add(port);
    }),
  );
  return busy;
}

async function main(args) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const worktreeRoot = git(root, "rev-parse", "--show-toplevel");
  const mainRoot = dirname(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const envFile = join(worktreeRoot, ".env");
  if (worktreeRoot === mainRoot) {
    if (args.includes("--remove-infra")) {
      console.error("[worktree-env] this is the main checkout: its infrastructure is shared and is not removed here.");
      process.exit(1);
    }
    console.log("[worktree-env] main checkout: nothing to change.");
    return;
  }

  if (args.includes("--remove-infra")) {
    const project = readEnv(envFile)?.COMPOSE_PROJECT_NAME;
    if (!project?.startsWith(OWN_PROJECT_PREFIX)) {
      console.log("[worktree-env] this worktree uses the shared infrastructure: nothing to remove.");
      return;
    }
    const result = spawnSync("docker", ["compose", "down", "--volumes", "--remove-orphans"], {
      cwd: worktreeRoot,
      stdio: "inherit",
    });
    process.exit(result.status ?? 1);
  }

  const mainEnv = readEnv(join(mainRoot, ".env"));
  if (!mainEnv) {
    console.error(
      `[worktree-env] ${mainRoot}/.env is missing. Run \`node scripts/ensure-env.mjs\` in the main checkout first.`,
    );
    process.exit(1);
  }
  ensureEnv();
  const current = readEnv(envFile);
  const ownInfra = args.includes("--own-infra")
    ? true
    : args.includes("--shared")
      ? false
      : Boolean(current.COMPOSE_PROJECT_NAME?.startsWith(OWN_PROJECT_PREFIX));

  const others = git(mainRoot, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length))
    .filter((path) => path !== worktreeRoot);
  const reserved = others
    .map((path) => readEnv(join(path, ".env")))
    .filter(Boolean)
    .flatMap((env) => PORT_KEYS.map((key) => Number(env[key])))
    .filter(Number.isInteger);
  const busy = await busyPorts();

  const updates = planWorktreeEnv({
    name: basename(worktreeRoot),
    exampleEnv: parseEnv(readFileSync(join(worktreeRoot, ".env.example"), "utf8")),
    mainEnv,
    mainComposeFile: join(mainRoot, "compose.yaml"),
    current,
    reserved,
    isFree: (port) => !busy.has(port),
    ownInfra,
  });
  writeFileSync(envFile, applyEnvUpdates(readFileSync(envFile, "utf8"), updates));

  const infra = ownInfra
    ? `own (${updates.COMPOSE_PROJECT_NAME}, Postgres ${updates.POSTGRES_PORT}, Valkey ${updates.REDIS_PORT}); start it with \`pnpm infra:up\``
    : `shared with the main checkout (Postgres ${updates.POSTGRES_PORT}, Valkey ${updates.REDIS_PORT})`;
  console.log(
    `[worktree-env] API on ${updates.API_ORIGIN}, web on http://localhost:${updates.WEB_PORT}; infrastructure: ${infra}.`,
  );
}

if (import.meta.main) await main(process.argv.slice(2));
