// ADR-0072: block after the real startup activity committed, before Temporal can record its local marker.
import { RUN_TASK_QUEUE } from "@agora/contracts";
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
import { FakeAgentRuntime, FakeRunLauncher } from "@agora/domain/testing";
import { NativeConnection, Worker } from "@temporalio/worker";
import { createActivities } from "../activities/index.ts";
import type { RunSettings } from "../config.ts";
import { workflowsPath } from "../worker.ts";

const input: {
  address: string;
  namespace: string;
  databaseUrl: string;
  redisUrl: string;
  redisPrefix: string;
  settings: RunSettings;
  step: "markRunWorking" | "beginGeneration";
} = JSON.parse(process.argv[2] ?? "{}");
const db = createDb({ url: input.databaseUrl });
const redis = createRedis({ url: input.redisUrl, keyPrefix: input.redisPrefix });
const connection = await NativeConnection.connect({ address: input.address });
const activities = createActivities(
  {
    db,
    redis,
    clock: systemClock,
    logger: createJsonLogger({ level: "warn" }),
    agentRuntime: new FakeAgentRuntime(),
    // ADR-0097: its Rooms have no personal run to launch.
    runLauncher: new FakeRunLauncher(),
    libraryIndex: createCoreLibraryIndex(undefined),
    messageAttachments: createConnectorsLibrarySources(undefined),
    toolServer: createMcpToolServer({ allowedHosts: [] }),
    toolTokens: createVaultToolTokens(undefined),
  },
  input.settings,
);
const worker = await Worker.create({
  connection,
  namespace: input.namespace,
  taskQueue: RUN_TASK_QUEUE,
  workflowsPath,
  activities,
  interceptors: {
    activity: [
      (context) => ({
        inbound: {
          async execute(given, next) {
            const result = await next(given);
            if (context.info.activityType === input.step) {
              process.stdout.write("committed\n");
              await new Promise(() => undefined);
            }
            return result;
          },
        },
      }),
    ],
  },
});
process.stdout.write("ready\n");
try {
  await worker.run();
} finally {
  await connection.close();
  await Promise.all([closeDb(db), redis.close()]);
}
