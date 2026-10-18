// Gives a git worktree of this repository its own API and web ports, so several worktrees can run
// `bun run dev` side by side. By default the worktree uses the Postgres and Valkey of the main checkout;
// `--own-infra` gives it containers of its own, and `--remove-infra` deletes them.
// Run it after `scripts/ensure-env.mjs`; in the main checkout it changes nothing.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { ensureEnv } from "./ensure-env.mjs";

const FIRST_PORT = {
  PORT: 3001,
  WEB_PORT: 5174,
  POSTGRES_PORT: 5433,
  REDIS_PORT: 6380,
  TEMPORAL_PORT: 7234,
  TEMPORAL_UI_PORT: 8234,
  // Above Valkey's search range and below Temporal's (#238).
  QDRANT_PORT: 6634,
  QDRANT_GRPC_PORT: 6834,
  // The Connectors' S3 server (#244), away from Temporal's search range.
  S3_PORT: 9070,
};
const SEARCH_LENGTH = 200;
const OWN_PROJECT_PREFIX = "agora-wt-";
const INFRA_KEYS = [
  "POSTGRES_PORT",
  "REDIS_PORT",
  "TEMPORAL_PORT",
  "TEMPORAL_UI_PORT",
  "TEMPORAL_ADDRESS",
  "QDRANT_PORT",
  "QDRANT_GRPC_PORT",
  "S3_PORT",
  "API_DATABASE_URL",
  "CORE_DATABASE_URL",
  "CREDENTIALS_DATABASE_URL",
  "CONNECTORS_DATABASE_URL",
  "CONNECTORS_S3_ENDPOINT",
  "TEST_S3_URL",
  "QDRANT_URL",
  "TEST_QDRANT_URL",
  "REDIS_URL",
  "TEST_DATABASE_ADMIN_URL",
  "TEST_REDIS_URL",
];

const URL_PORT_KEY = {
  API_DATABASE_URL: "POSTGRES_PORT",
  TEST_DATABASE_ADMIN_URL: "POSTGRES_PORT",
  REDIS_URL: "REDIS_PORT",
  TEST_REDIS_URL: "REDIS_PORT",
  CORE_DATABASE_URL: "POSTGRES_PORT",
  CREDENTIALS_DATABASE_URL: "POSTGRES_PORT",
  QDRANT_URL: "QDRANT_GRPC_PORT",
  TEST_QDRANT_URL: "QDRANT_GRPC_PORT",
  CONNECTORS_DATABASE_URL: "POSTGRES_PORT",
  CONNECTORS_S3_ENDPOINT: "S3_PORT",
  TEST_S3_URL: "S3_PORT",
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
  // The login sends the browser back to the web's own origin, which differs per worktree (ADR-0020).
  updates.BETTER_AUTH_URL = `http://localhost:${updates.WEB_PORT}/api/auth`;
  if (ownInfra) {
    updates.COMPOSE_PROJECT_NAME = composeProjectName(name);
    updates.COMPOSE_FILE = undefined;
    updates.POSTGRES_PORT = String(pick("POSTGRES_PORT"));
    updates.REDIS_PORT = String(pick("REDIS_PORT"));
    updates.TEMPORAL_PORT = String(pick("TEMPORAL_PORT"));
    updates.TEMPORAL_UI_PORT = String(pick("TEMPORAL_UI_PORT"));
    updates.QDRANT_PORT = String(pick("QDRANT_PORT"));
    updates.QDRANT_GRPC_PORT = String(pick("QDRANT_GRPC_PORT"));
    updates.S3_PORT = String(pick("S3_PORT"));
    // Temporal's address is host:port, not a URL.
    updates.TEMPORAL_ADDRESS = `localhost:${updates.TEMPORAL_PORT}`;
    for (const [key, portKey] of Object.entries(URL_PORT_KEY)) {
      updates[key] = withPort(mainEnv[key] ?? exampleEnv[key], updates[portKey]);
    }
    return updates;
  }
  // A main checkout whose .env predates a variable runs its infrastructure on the example's default.
  for (const key of INFRA_KEYS) updates[key] = mainEnv[key] ?? exampleEnv[key];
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

const PORT_KEYS = Object.keys(FIRST_PORT);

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
        "Run `bun run worktree:remove-infra` first, then `bun run worktree:env --shared`.",
    );
  }
  return false;
}

/** The port that serves as this clone's lock, in 40000–49999, derived from its .git directory. */
export function lockPortFor(gitCommonDir) {
  return 40000 + (createHash("sha256").update(gitCommonDir).digest().readUInt32BE(0) % 10000);
}

function tryListen(port) {
  return new Promise((resolve, reject) => {
    // The port only marks the lock: a client that connects is dropped at once, or close() would wait for it
    // and the run would never finish.
    const server = createServer((socket) => socket.destroy());
    server.once("error", (error) => (error.code === "EADDRINUSE" ? resolve(undefined) : reject(error)));
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => resolve(server));
  });
}

/**
 * Runs `fn` while holding the lock shared by every worktree of the clone, so two runs never hand out the
 * same ports. The lock is listening on a fixed local port: only one process can, and the OS frees it when
 * that process ends, even when it is killed. A lock file would need to decide when its owner is gone, and
 * every way of deciding it races with another run.
 */
export async function withLock(port, fn, { timeoutMs = 60_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let server = await tryListen(port);
  while (!server) {
    if (Date.now() > deadline) {
      throw new Error(`the lock on 127.0.0.1:${port} is still held by another run (or by another program).`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    server = await tryListen(port);
  }
  try {
    return await fn();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * From reading the ports other worktrees hold to writing ours, under one lock: two runs at once would
 * otherwise see the same free ports.
 */
export async function writeWorktreeEnv({ lockPort, lockTimeoutMs, envFile, reservedPorts, plan }) {
  return withLock(
    lockPort,
    async () => {
      const updates = await plan(parseEnv(readFileSync(envFile, "utf8")), reservedPorts());
      writeFileSync(envFile, applyEnvUpdates(readFileSync(envFile, "utf8"), updates));
      return updates;
    },
    { timeoutMs: lockTimeoutMs },
  );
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
    console.log("[worktree-env] own infrastructure removed. Run `bun run worktree:env` to use the shared one again.");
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
  const updates = await writeWorktreeEnv({
    lockPort: lockPortFor(gitCommonDir),
    lockTimeoutMs: 60_000,
    envFile,
    reservedPorts: () =>
      git(mainRoot, "worktree", "list", "--porcelain")
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length))
        .filter((path) => path !== worktreeRoot)
        .map((path) => readEnv(join(path, ".env")))
        .filter(Boolean)
        .flatMap((env) => PORT_KEYS.map((key) => Number(env[key])))
        .filter(Number.isInteger),
    plan: async (current, reserved) => {
      const busy = await busyPorts();
      return planWorktreeEnv({
        name: basename(worktreeRoot),
        exampleEnv: parseEnv(readFileSync(join(worktreeRoot, ".env.example"), "utf8")),
        mainEnv,
        mainComposeFile: join(mainRoot, "compose.yaml"),
        current,
        reserved,
        isFree: (port) => !busy.has(port),
        ownInfra,
      });
    },
  });

  const infra = ownInfra
    ? `own (${updates.COMPOSE_PROJECT_NAME}, Postgres ${updates.POSTGRES_PORT}, Valkey ${updates.REDIS_PORT}, Temporal ${updates.TEMPORAL_PORT}, Qdrant ${updates.QDRANT_GRPC_PORT}); start it with \`bun run infra:up\``
    : `shared with the main checkout (Postgres ${updates.POSTGRES_PORT}, Valkey ${updates.REDIS_PORT})`;
  console.log(
    `[worktree-env] API on ${updates.API_ORIGIN}, web on http://localhost:${updates.WEB_PORT}; infrastructure: ${infra}.`,
  );
}

if (import.meta.main) await main(process.argv.slice(2));
