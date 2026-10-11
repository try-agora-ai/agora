// Worker em processo próprio: `node src/worker.ts`, com TEMPORAL_ADDRESS apontando para o servidor.
// É o que o cenário de queda mata com SIGKILL.
import { DefaultLogger, NativeConnection, Runtime } from "@temporalio/worker";
import { trace } from "./trace.ts";
import { createWorker } from "./worker-factory.ts";

const address = process.env.TEMPORAL_ADDRESS ?? "localhost:7233";
const label = process.env.WORKER_LABEL ?? `worker-${process.pid}`;

Runtime.install({ logger: new DefaultLogger("WARN") });
const connection = await NativeConnection.connect({ address });
const worker = await createWorker(connection, {
  identity: label,
  maxHeartbeatThrottleInterval: Number(process.env.MAX_HEARTBEAT_THROTTLE_MS ?? 1000),
  shutdownGraceTime: Number(process.env.SHUTDOWN_GRACE_MS ?? 0),
});
trace(label, "pronto", { address, node: process.version, pid: process.pid });
try {
  await worker.run();
  trace(label, "encerrado de forma ordenada");
} finally {
  await connection.close();
}
