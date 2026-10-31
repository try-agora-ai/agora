import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import { loadTestEnv } from "../tests/config.ts";
import setup from "../tests/global-setup.ts";

// fails if: the cloud fallback declaration is accepted on a local machine or in CI
test("the integration setup refuses the Redis stand-in outside a cloud session before connecting", () => {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", 'import setup from "./tests/global-setup.ts"; await setup({ name: "guard" });'],
    {
      cwd: new URL("..", import.meta.url),
      env: {
        ...process.env,
        TEST_DATABASE_ADMIN_URL: "postgres://agora:agora@127.0.0.1:1/agora_test_guard",
        TEST_REDIS_URL: "redis://127.0.0.1:1",
        AGORA_CLOUD_REDIS_FALLBACK: "true",
        CLAUDE_CODE_REMOTE: "false",
      },
      encoding: "utf8",
    },
  );

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /AGORA_CLOUD_REDIS_FALLBACK is set outside a Claude Code cloud session/);
  assert.match(result.stderr, /remove the variable from .env/);
});

// Drawn per execution of this file, like the run id of the setup: two executions at once (two worktrees on one
// Postgres) neither see nor drop each other's databases. The setup takes lowercase letters only as a package name.
const SCOPE = `setupprobe${Array.from(randomBytes(8), (byte) => String.fromCharCode(97 + (byte % 26))).join("")}`;
const DEAD_RUN = randomBytes(4).toString("hex");

/**
 * What Vitest hands the global setup: the package name, what the package's config provides (`migrationsDir`), and
 * where the values given to the workers go.
 */
function project(config = {}) {
  const provided = {};
  return { name: SCOPE, getProvidedContext: () => config, provide: (key, value) => (provided[key] = value), provided };
}

const runDatabases = (run) => [
  `agora_test_${SCOPE}_${run}_template`,
  `agora_test_${SCOPE}_${run}_w1`,
  `agora_test_${SCOPE}_${run}_w2`,
  `agora_test_${SCOPE}_${run}_w3`,
  `agora_test_${SCOPE}_${run}_w4`,
];

// fails if: a run drops the databases of another run of the same package still going (two worktrees on one
// Postgres), leaves its own behind, or keeps those of a run that died without its teardown
test("two runs of one package on the same Postgres keep each other's databases and drop only their own", async () => {
  const admin = new pg.Client({ connectionString: loadTestEnv().adminUrl });
  await admin.connect();
  const databases = async () =>
    (await admin.query("select datname from pg_database where datname like $1", [`agora\\_test\\_${SCOPE}\\_%`])).rows
      .map((row) => row.datname)
      .sort();
  // A run left open keeps its admin connection, and node --test never exits: whatever fails, every run is ended.
  const running = new Set();
  const start = async (project) => {
    const end = await setup(project);
    assert.equal(typeof end, "function");
    running.add(end);
    return async () => {
      running.delete(end);
      await end();
    };
  };
  try {
    // Left by a run killed before its teardown, and by the naming before runs had an id.
    await admin.query(`CREATE DATABASE agora_test_${SCOPE}_${DEAD_RUN}_w1`);
    await admin.query(`CREATE DATABASE agora_test_${SCOPE}_w1`);

    const first = project();
    const endFirst = await start(first);
    assert.match(first.provided.run, /^[0-9a-f]{8}$/);
    assert.deepEqual(await databases(), runDatabases(first.provided.run));

    const second = project();
    const endSecond = await start(second);
    assert.notEqual(second.provided.run, first.provided.run);
    assert.deepEqual(
      await databases(),
      [...runDatabases(first.provided.run), ...runDatabases(second.provided.run)].sort(),
    );

    await endFirst();
    assert.deepEqual(await databases(), runDatabases(second.provided.run));
    await endSecond();
    assert.deepEqual(await databases(), []);
  } finally {
    try {
      await Promise.allSettled([...running].map((end) => end()));
      for (const name of await databases()) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  }
});

// fails if: a service with its own database (ADR-0004) gets its test databases from the API's migrations (#244)
test("a package that names its own migrations gets its test databases from them, not from the API's", async () => {
  const migrationsDir = new URL("../apps/connectors/migrations", import.meta.url).pathname;
  const admin = new pg.Client({ connectionString: loadTestEnv().adminUrl });
  await admin.connect();
  const own = project({ migrationsDir });
  const end = await setup(own);
  try {
    const worker = new pg.Client({
      connectionString: Object.assign(new URL(loadTestEnv().adminUrl), {
        pathname: `/agora_test_${SCOPE}_${own.provided.run}_w1`,
      }).toString(),
    });
    await worker.connect();
    const tables = await worker
      .query("select tablename from pg_tables where schemaname = 'public' order by tablename")
      .finally(() => worker.end());
    assert.deepEqual(
      tables.rows.map((row) => row.tablename),
      [
        "agora_migrations",
        "connector",
        "document_upsert",
        "drive_cursor",
        "drive_node",
        "message_attachment",
        "notion_node",
        "notion_root",
        "uploaded_file",
      ],
    );
  } finally {
    await end();
    await admin.end();
  }
});
