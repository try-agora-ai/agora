// A run worker in a process of its own, for the test that kills it with SIGKILL in the middle of a generation
// (#18): its agent runtime makes `modelCalls` calls to the model (#20), then generates until aborted, and it says
// "generating" on stdout when the reply started.
// The test passes everything as one JSON argument; it reads no environment.
import {
  closeDb,
  createConnectorsLibrarySources,
  createCoreLibraryIndex,
  createDb,
  createJsonLogger,
  createMcpToolServer,
  createRedis,
  createVaultToolTokens,
  systemClock,
} from "@agora/domain";
import { FakeAgentRuntime, FakeRoutineScheduler, FakeRunLauncher } from "@agora/domain/testing";
import { NativeConnection } from "@temporalio/worker";
import type { RunSettings } from "../config.ts";
import { createRunWorker, workflowsPath } from "../worker.ts";

type DoomedWorkerInput = {
  address: string;
  namespace: string;
  databaseUrl: string;
  redisUrl: string;
  redisPrefix: string;
  settings: RunSettings;
  modelCalls?: number;
};

const input: DoomedWorkerInput = JSON.parse(process.argv[2] ?? "{}");
// #1321: it tells its requests, as pi does, so the one a SIGKILL leaves in flight is known to be open.
const runtime = new FakeAgentRuntime()
  .willTellRequests()
  .willGenerateUntilAborted(input.modelCalls ?? 0, { costUsd: 0.01 });
void runtime.callStarted(1).then(() => process.stdout.write("generating\n"));
const db = createDb({ url: input.databaseUrl });
const redis = createRedis({ url: input.redisUrl, keyPrefix: input.redisPrefix });
const connection = await NativeConnection.connect({ address: input.address });
const worker = await createRunWorker({
  connection,
  namespace: input.namespace,
  deps: {
    db,
    redis,
    clock: systemClock,
    logger: createJsonLogger({ level: "warn" }),
    agentRuntime: runtime,
    // ADR-0097: its Rooms have no personal run to launch.
    runLauncher: new FakeRunLauncher(),
    // Its Rooms have no Collection, so the run offers no search and the Core is never asked (#250).
    libraryIndex: createCoreLibraryIndex(undefined),
    messageAttachments: createConnectorsLibrarySources(undefined),
    // Nor a Tool: no server nor the vault is ever asked (#384).
    toolServer: createMcpToolServer({ allowedHosts: [] }),
    toolTokens: createVaultToolTokens(undefined),
    // ADR-0123: nor a Routine.
    routineScheduler: new FakeRoutineScheduler(),
    agentRequestCaps: { messageMaxAgents: 3, agentMaxQueuedRuns: 5 },
    modelProviders: [],
  },
  settings: input.settings,
  maxHeartbeatThrottleMs: 1_000,
  shutdownGraceMs: 0,
  workflows: { workflowsPath },
  identity: "doomed-worker",
});
process.stdout.write("ready\n");
try {
  await worker.run();
} finally {
  await connection.close();
  await Promise.allSettled([closeDb(db), redis.close()]);
}
