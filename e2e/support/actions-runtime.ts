import { startOtlpReceiver } from "@agora/telemetry/testing";
import { gate } from "./collaboration.ts";
import { FakeModel } from "./fake-model.ts";
import type { Service } from "./processes.ts";
import { startRunWorker, stopRunWorker } from "./run-worker.ts";

/** Owns the real worker, provider fake and telemetry of the six-step actions journey (#393). */
export class ActionsRuntime {
  readonly model = new FakeModel();
  private worker: Service | undefined;
  private modelUrl = "";
  private receiver: Awaited<ReturnType<typeof startOtlpReceiver>> | undefined;
  private readonly holds: Array<() => void> = [];
  private readonly logs: string[] = [];

  get telemetry() {
    if (!this.receiver) throw new Error("The actions journey telemetry receiver has not started");
    return this.receiver;
  }

  async start() {
    this.receiver = await startOtlpReceiver();
    this.modelUrl = await this.model.start();
    await this.restartWorker("60000");
  }

  async restartWorker(ttl: string) {
    await this.stopWorker();
    this.worker = await startRunWorker(this.modelUrl, {
      APPROVAL_TTL_MS: ttl,
      OTEL_EXPORTER_OTLP_ENDPOINT: this.telemetry.endpoint,
      OTEL_SERVICE_NAME: "agora-run-worker",
      OTEL_BSP_SCHEDULE_DELAY: "200",
    });
    // Service.output keeps only a tail. Keep every line from readiness onward for the final privacy check.
    this.logs.push(this.worker.output());
    const keep = (chunk: Buffer) => this.logs.push(chunk.toString("utf8"));
    this.worker.process.stdout?.on("data", keep);
    this.worker.process.stderr?.on("data", keep);
  }

  hold() {
    const hold = gate();
    this.holds.push(hold.open);
    return hold;
  }

  workerLogs() {
    return this.logs.join("\n");
  }

  /** Stopping flushes telemetry as well as handing any unfinished activity back to Temporal. */
  async stopWorker() {
    if (this.worker) {
      await stopRunWorker(this.worker);
      this.worker = undefined;
    }
  }

  async close() {
    for (const open of this.holds.splice(0)) open();
    try {
      await this.stopWorker();
    } finally {
      try {
        await this.model.stop();
      } finally {
        await this.receiver?.close();
      }
    }
  }
}
