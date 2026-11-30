import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { productionWorkerEnv } from "./testing/production-env.ts";

// #1072: pi loads its OAuth flows through an import relative to its own file, which the bundle moves into
// dist/main.mjs; from source it worked, from the image every subscription Run failed with oauth_auth. So this test
// builds the worker as the image does and starts dist/main.mjs, not the source.

const WORKER_DIR = fileURLToPath(new URL("..", import.meta.url));
const WORKSPACE_ID = "0199e5c2-0000-7000-8000-000000000002";
const directories: string[] = [];

beforeAll(async () => {
  await promisify(execFile)("bun", ["run", "build"], { cwd: WORKER_DIR });
});
afterAll(async () => {
  await Promise.all(directories.map((directory) => rm(directory, { recursive: true, force: true })));
});

/**
 * Starts the bundled worker against nothing reachable: it stops at the first connection, after its start checks.
 * `production`: the production environment it starts with, productionWorkerEnv's unless a test leaves part of it out.
 */
async function startBundledWorker(codexCredential: string, production = productionWorkerEnv) {
  const directory = await mkdtemp(join(tmpdir(), "agora-subscription-"));
  directories.push(directory);
  const child = spawn(process.execPath, ["dist/main.mjs"], {
    cwd: WORKER_DIR,
    env: production({
      API_DATABASE_URL: "postgres://127.0.0.1:1/unreachable",
      REDIS_URL: "redis://127.0.0.1:1",
      TEMPORAL_ADDRESS: "127.0.0.1:1",
      OPENAI_API_KEY: "test-key-not-real",
      SUBSCRIPTION_CREDENTIALS_DIR: directory,
      SUBSCRIPTION_WORKSPACE_IDS: WORKSPACE_ID,
      CODEX_OAUTH_CREDENTIAL: codexCredential,
    }),
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const [code] = await once(child, "close");
  const lines: Array<Record<string, unknown>> = output
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
  return { code, lines };
}

// fails if: the bundled worker cannot load pi's OAuth flow for Codex, the oauth_auth of every subscription Run
it("the bundled worker derives the Codex subscription's auth before it starts", async () => {
  const { lines } = await startBundledWorker(
    JSON.stringify({ type: "oauth", access: "access-not-real", refresh: "refresh-not-real", expires: 4102444800000 }),
  );

  expect(lines.filter((line) => line.msg === "run worker refused to start")).toEqual([]);
  expect(lines.find((line) => line.msg === "subscription auth ready")?.providers).toEqual(["openai-codex"]);
});

// fails if: a subscription credential the worker cannot use lets it start and fail each Run instead
it("the bundled worker refuses to start with a subscription credential it cannot use", async () => {
  const { code, lines } = await startBundledWorker(JSON.stringify({ type: "oauth", access: "access-not-real" }));

  expect(code).toBe(1);
  expect(lines.find((line) => line.msg === "run worker refused to start")?.reason).toBe(
    "The subscription credential of openai-codex is unusable (credential)",
  );
});

// fails if: the bundled worker starts in production without SIGN_UP, which the API refuses (ADR-0173)
it("the bundled worker refuses to start in production without SIGN_UP", async () => {
  const { SIGN_UP: _, ...withoutSignUp } = productionWorkerEnv({});
  const { code, lines } = await startBundledWorker(
    JSON.stringify({ type: "oauth", access: "access-not-real", refresh: "refresh-not-real", expires: 4102444800000 }),
    (env) => ({ ...withoutSignUp, ...env }),
  );

  expect(code).toBe(1);
  expect(lines.find((line) => line.msg === "run worker refused to start")?.reason).toBe(
    "Invalid environment: SIGN_UP is required in production, as on the API (ADR-0173)",
  );
});
