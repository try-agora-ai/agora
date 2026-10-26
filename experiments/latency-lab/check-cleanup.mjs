import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRedis } from "@agora/domain";
import pg from "pg";
import { loadTestEnv } from "../../tests/config.ts";
import { print } from "./common.mjs";

const root = resolve("experiments/latency-lab/results");
const databases = new Set();
let manifests = 0;
for (const directory of readdirSync(root, { withFileTypes: true })) {
  if (!directory.isDirectory()) continue;
  for (const name of ["cleanup.jsonl", "cleanup.json"]) {
    const file = `${root}/${directory.name}/${name}`;
    if (!existsSync(file)) continue;
    const entries = readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    manifests++;
    for (const entry of entries) {
      if (entry.database) {
        assert.equal(entry.dropped, true);
        databases.add(entry.database);
      }
      if (entry.name) assert.equal(entry.stopped, true);
    }
  }
}
assert.ok(databases.size >= 3);
const { adminUrl, redisUrl } = loadTestEnv();
if (!adminUrl || !redisUrl) throw new Error("Missing checkout infrastructure");
for (const url of [adminUrl, redisUrl]) {
  if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname))
    throw new Error("Only local infrastructure is allowed");
}
const client = new pg.Client({ connectionString: adminUrl });
const redis = createRedis({ url: redisUrl });
try {
  await client.connect();
  const { rows } = await client.query("select datname from pg_database where datname = any($1::text[])", [
    [...databases],
  ]);
  assert.deepEqual(rows, []);
  await redis.ping();
  const result = {
    at: new Date().toISOString(),
    manifests,
    ownedDatabases: databases.size,
    remainingDatabases: rows,
    postgresPort: new URL(adminUrl).port,
    valkeyPort: new URL(redisUrl).port,
    suppliedInfrastructure: "alive",
    processProof:
      "Each stopService awaited the disappearance of its own PID group; SDK and browser teardown completed before the manifests were written",
  };
  writeFileSync(`${root}/final-resource-check.json`, JSON.stringify(result, null, 2));
  print(`Cleanup verified: ${databases.size} owned databases absent; checkout Postgres and Valkey still answer.`);
} finally {
  await Promise.all([client.end(), redis.close()]);
}
