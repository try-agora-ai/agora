// Gives a git worktree of this repository its own API and web ports, so several worktrees can run
// `pnpm dev` side by side. By default the worktree uses the Postgres and Valkey of the main checkout;
// `--own-infra` gives it containers of its own, and `--remove-infra` deletes them.
// Run it after `scripts/ensure-env.mjs`; in the main checkout it changes nothing.
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { ensureEnv } from "./ensure-env.mjs";

const FIRST_PORT = { PORT: 3001, WEB_PORT: 5174, POSTGRES_PORT: 5433, REDIS_PORT: 6380 };
const SEARCH_LENGTH = 200;
const OWN_PROJECT_PREFIX = "agora-wt-";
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

/**
 * The `docker compose down` of this worktree's own infrastructure. The project comes from the worktree's
 * .env and is passed explicitly: compose would otherwise prefer a COMPOSE_PROJECT_NAME or COMPOSE_FILE
 * inherited from the shell, and delete the containers of another worktree.
 */
export function removeInfraCommand(fileEnv, processEnv) {
  const { COMPOSE_PROJECT_NAME: _project, COMPOSE_FILE: _file, ...env } = processEnv;
  return {
    args: ["compose", "--project-name", fileEnv.COMPOSE_PROJECT_NAME, "down", "--volumes", "--remove-orphans"],
    env,
    // Without the project name, .env no longer claims containers that are gone, and --shared is allowed again.
    envUpdates: { COMPOSE_PROJECT_NAME: undefined },
  };
}

/** Whether the worktree uses its own infrastructure. The mode lives in .env, so a run without options keeps it. */
export function infraMode(current, args) {
  const own = Boolean(current.COMPOSE_PROJECT_NAME?.startsWith(OWN_PROJECT_PREFIX));
  if (args.includes("--own-infra")) return true;
  if (!args.includes("--shared")) return own;
  if (own) {
    // Switching would drop the project name from .env, the only record of containers that would stay behind.
    throw new Error(
      `this worktree has its own infrastructure (${current.COMPOSE_PROJECT_NAME}). ` +
        "Run `pnpm worktree:remove-infra` first, then `pnpm worktree:env --shared`.",
    );
  }
  return false;
}

const LOCK_STALE_MS = 60_000;
const LOCK_TIMEOUT_MS = 60_000;

/** Runs `fn` while holding a lock file shared by every worktree, so two runs never hand out the same ports. */
export async function withLock(path, fn) {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      closeSync(openSync(path, "wx"));
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      // A run killed while holding the lock leaves the file behind; after a minute it is not running anymore.
      if (Date.now() - statSync(path, { throwIfNoEntry: false })?.mtimeMs > LOCK_STALE_MS) {
        unlinkSync(path);
        continue;
      }
      if (Date.now() > deadline) throw new Error(`${path} is still held by another run after a minute.`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  try {
    return await fn();
  } finally {
    unlinkSync(path);
  }
}

async function main(args) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const worktreeRoot = git(root, "rev-parse", "--show-toplevel");
  const gitCommonDir = git(root, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const mainRoot = dirname(gitCommonDir);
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
    const fileEnv = readEnv(envFile) ?? {};
    if (!fileEnv.COMPOSE_PROJECT_NAME?.startsWith(OWN_PROJECT_PREFIX)) {
      console.log("[worktree-env] this worktree uses the shared infrastructure: nothing to remove.");
      return;
    }
    const { args: composeArgs, env, envUpdates } = removeInfraCommand(fileEnv, process.env);
    const result = spawnSync("docker", composeArgs, { cwd: worktreeRoot, env, stdio: "inherit" });
    if (result.status !== 0) process.exit(result.status ?? 1);
    writeFileSync(envFile, applyEnvUpdates(readFileSync(envFile, "utf8"), envUpdates));
    console.log("[worktree-env] own infrastructure removed. Run `pnpm worktree:env` to use the shared one again.");
    return;
  }

  const mainEnv = readEnv(join(mainRoot, ".env"));
  if (!mainEnv) {
    console.error(
      `[worktree-env] ${mainRoot}/.env is missing. Run \`node scripts/ensure-env.mjs\` in the main checkout first.`,
    );
    process.exit(1);
  }
  ensureEnv();
  let ownInfra;
  try {
    ownInfra = infraMode(readEnv(envFile), args);
  } catch (error) {
    console.error(`[worktree-env] ${error.message}`);
    process.exit(1);
  }
  let updates;
  // From reading the other worktrees' ports to writing ours, under one lock: two runs at once
  // would otherwise see the same free ports.
  await withLock(join(gitCommonDir, "agora-worktree-env.lock"), async () => {
    const current = readEnv(envFile);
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

    updates = planWorktreeEnv({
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
  });

  const infra = ownInfra
    ? `own (${updates.COMPOSE_PROJECT_NAME}, Postgres ${updates.POSTGRES_PORT}, Valkey ${updates.REDIS_PORT}); start it with \`pnpm infra:up\``
    : `shared with the main checkout (Postgres ${updates.POSTGRES_PORT}, Valkey ${updates.REDIS_PORT})`;
  console.log(
    `[worktree-env] API on ${updates.API_ORIGIN}, web on http://localhost:${updates.WEB_PORT}; infrastructure: ${infra}.`,
  );
}

if (import.meta.main) await main(process.argv.slice(2));
