import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { createRedis } from "@agora/domain";
import pg from "pg";
import { loadTestEnv } from "../../tests/config.ts";

const alive = (pid, group = false) => {
  try {
    process.kill(group ? -pid : pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
const listening = (address) =>
  new Promise((resolve) => {
    const [host, port] = address.split(":");
    const socket = connect({ host, port: Number(port) });
    socket.setTimeout(1000, () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

/**
 * Checks what a run opened, from acquisition manifests written before cleanup: every PID it started is gone, every database it created was
 * dropped and every local Temporal stopped answering. The checkout's Postgres and Valkey were never the run's: they
 * must still answer. Nothing is stopped or removed here.
 */
export async function checkCleanup(run) {
  const pids = [];
  const databases = [];
  const temporals = [];
  const missing = [];
  const addresses = [];
  for (const entry of readdirSync(run, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = join(run, entry.name, "resources.jsonl");
    if (!existsSync(file)) {
      missing.push(entry.name);
      continue;
    }
    for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
      const item = JSON.parse(line);
      if (item.pid) pids.push({ pid: item.pid, group: item.group });
      if (item.harnessPid) pids.push({ pid: item.harnessPid });
      if (item.workerPid) pids.push({ pid: item.workerPid });
      if (item.database) databases.push({ name: item.database, dropped: item.dropped });
      if (item.temporalAddress) temporals.push(item.temporalAddress);
      if (item.address) addresses.push(item.address);
    }
  }
  const { adminUrl, redisUrl } = loadTestEnv();
  if (!adminUrl || !redisUrl) throw new Error("The checkout test infrastructure is missing");
  const client = new pg.Client({ connectionString: adminUrl });
  const redis = createRedis({ url: redisUrl });
  try {
    await client.connect();
    const { rows } = await client.query("select datname from pg_database where datname = any($1::text[])", [
      databases.map((d) => d.name),
    ]);
    await redis.ping();
    const result = {
      at: new Date().toISOString(),
      passesWithoutManifest: missing,
      livePids: pids.filter((item) => alive(item.pid, item.group)).map((item) => item.pid),
      ownedDatabases: databases.length,
      remainingDatabases: rows.map((row) => row.datname),
      temporalAddresses: temporals.length,
      temporalListening: (await Promise.all(temporals.map(async (a) => ((await listening(a)) ? a : null)))).filter(
        Boolean,
      ),
      listeningAddresses: (
        await Promise.all(addresses.map(async (address) => ((await listening(address)) ? address : null)))
      ).filter(Boolean),
      postgresPort: new URL(adminUrl).port,
      valkeyPort: new URL(redisUrl).port,
      suppliedInfrastructure: "de pé",
    };
    writeFileSync(join(run, "cleanup-check.json"), `${JSON.stringify(result, null, 2)}\n`);
    return result;
  } finally {
    await Promise.all([client.end(), redis.close()]);
  }
}
