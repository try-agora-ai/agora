import { NativeConnection, Worker } from "@temporalio/worker";
import { TASK_QUEUE } from "../canaries.ts";
import { getTelemetry } from "../telemetry/sdk.ts";
import * as activities from "./activities.ts";
import { tracingWorkerOptions, workflowsPath } from "./worker-options.ts";

const telemetry = getTelemetry();
const connection = await NativeConnection.connect({ address: process.env.TEMPORAL_ADDRESS ?? "127.0.0.1:7233" });
const worker = await Worker.create({
  connection,
  taskQueue: TASK_QUEUE,
  workflowsPath,
  activities,
  ...tracingWorkerOptions(telemetry),
});

process.on("SIGTERM", () => worker.shutdown());
process.on("SIGINT", () => worker.shutdown());

process.stdout.write(
  `${JSON.stringify({ msg: "worker listening", taskQueue: TASK_QUEUE, tracing: Boolean(telemetry) })}\n`,
);
await worker.run();
await telemetry?.shutdown();
await connection.close();
