// #386: a run worker in a process of its own, for the test that kills it with SIGKILL while it executes an approved
// write: its Tool calls the fake Linear once, says "called" on stdout, and never answers the run, its heartbeat going
// on until the process dies. The test passes everything as one JSON argument; it reads no environment.
import {
  closeDb,
  createConnectorsLibrarySources,
  createCoreLibraryIndex,
  createDb,
  createJsonLogger,
  createMcpToolServer,
  createRedis,
  systemClock,
  type ToolServer,
  type ToolTokens,
} from "@agora/domain";
import { FakeAgentRuntime, FakeRoutineScheduler, FakeRunLauncher } from "@agora/domain/testing";
import { NativeConnection } from "@temporalio/worker";
import type { RunSettings } from "../config.ts";
import { createRunWorker, workflowsPath } from "../worker.ts";

type DoomedActionWorkerInput = {
  address: string;
  namespace: string;
  databaseUrl: string;
  redisUrl: string;
  redisPrefix: string;
  settings: RunSettings;
  linearHost: string;
  token: string;
};

const input: DoomedActionWorkerInput = JSON.parse(process.argv[2] ?? "{}");
const real = createMcpToolServer({ allowedHosts: [input.linearHost] });
const toolServer: ToolServer = {
  listOperations: (server) => real.listOperations(server),
  async callOperation(server, call) {
    await real.callOperation(server, call);
    process.stdout.write("called\n");
    return new Promise(() => undefined);
  },
};
// The vault of the test is in its own process: this one hands out the Tool's token as the vault would.
const toolTokens: ToolTokens = {
  readToolToken: async () => ({ ok: true, value: { token: input.token, grant: 1 } }),
};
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
    // It only goes on with a decided approval and its action; a generation here is a call nobody scripted.
    agentRuntime: new FakeAgentRuntime(),
    // ADR-0097: its Rooms have no personal run to launch.
    runLauncher: new FakeRunLauncher(),
    libraryIndex: createCoreLibraryIndex(undefined),
    messageAttachments: createConnectorsLibrarySources(undefined),
    toolServer,
    toolTokens,
    // ADR-0117: nor a Routine.
    routineScheduler: new FakeRoutineScheduler(),
    agentRequestCaps: { messageMaxAgents: 3, agentMaxQueuedRuns: 5 },
    modelProviders: [],
  },
  settings: input.settings,
  maxHeartbeatThrottleMs: 500,
  shutdownGraceMs: 0,
  workflows: { workflowsPath },
  identity: "doomed-action-worker",
});
process.stdout.write("ready\n");
try {
  await worker.run();
} finally {
  await connection.close();
  await Promise.allSettled([closeDb(db), redis.close()]);
}
