import { randomUUID } from "node:crypto";
import { testWorkerConnections } from "@agora/domain/testing";
import { beforeEach, expect, it } from "vitest";
import { closeDb, createDb, type Db } from "../db/db.ts";
import { systemClock } from "../deps.ts";
import { ensureConnector, readConnectorSync } from "./connectors.ts";

// #1198: the Library's dialog reads a new Connection's roots twice at once (a remount, an aborted request the API
// still serves), and each reading puts the Connection's connector first. Both must succeed and leave one connector.

const workspaceA = "0199e5c2-0000-7000-8000-0000000004a1";
const workspaceB = "0199e5c2-0000-7000-8000-0000000004a2";
/** Enough simultaneous first calls that Postgres interleaves their inserts into the connector's two unique indexes. */
const ROUNDS = 100;
const CALLERS = 8;

let db: Db;
beforeEach(() => {
  // One connection per caller, so the inserts really run at the same time in Postgres.
  db = createDb({ url: testWorkerConnections().databaseUrl, max: CALLERS });
  return () => closeDb(db);
});

const deps = () => ({
  db,
  clock: systemClock,
  rootsReader: { read: () => Promise.reject(new Error("A Google Drive connector reads no roots ahead")) },
});

const first = (workspaceId: string, connectorId: string) =>
  ensureConnector(deps(), {
    workspaceId,
    connectorId,
    provider: "google_drive",
    dataSourceId: randomUUID(),
    credentialId: randomUUID(),
  });

// fails if: a caller that loses the race to insert the connector gets a unique violation instead of the one connector
it("simultaneous first calls for a Connection all succeed and leave its one connector", async () => {
  const failures: string[] = [];
  const connectors: string[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    const connectorId = randomUUID();
    const calls = await Promise.allSettled(Array.from({ length: CALLERS }, () => first(workspaceA, connectorId)));
    for (const call of calls) if (call.status === "rejected") failures.push(String(call.reason.cause ?? call.reason));
    if (await readConnectorSync({ db }, { workspaceId: workspaceA, connectorId })) connectors.push(connectorId);
  }
  expect(failures).toEqual([]);
  expect(connectors).toHaveLength(ROUNDS);
});

// fails if: the connector's insert stops being bound to its workspace
it("the connector put for one workspace is not another workspace's", async () => {
  const connectorId = randomUUID();
  await first(workspaceA, connectorId);
  expect(await readConnectorSync({ db }, { workspaceId: workspaceB, connectorId })).toBeUndefined();
  expect(await readConnectorSync({ db }, { workspaceId: workspaceA, connectorId })).toBeDefined();
});
