import { randomUUID } from "node:crypto";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, it } from "vitest";
import type { createCheckpointActivities } from "../activities/room-checkpoint.ts";
import type { createMemoryActivities } from "../activities/room-memory.ts";

// fails if: the workflow publishes before admission, skips continuity, or exceeds the maintainer's 500-event range
it("waits for its checkpoint and maintains bounded ranges before publication", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const order: string[] = [];
  let inspections = 0;
  const activities: ReturnType<typeof createCheckpointActivities> & ReturnType<typeof createMemoryActivities> = {
    inspectRoomCheckpoint: async () => {
      inspections++;
      return inspections <= 11
        ? { throughSeq: 1001, maintenanceThroughSeq: 0, delayMs: Math.max(0, 660_000 - inspections * 60_000) }
        : null;
    },
    maintainRoomMemory: async (input) => {
      order.push(`maintain:${input.throughSeq}`);
      return { status: "processed", admitted: 0, replayed: false, processedThroughSeq: input.throughSeq };
    },
    publishRoomCheckpoint: async (input) => {
      order.push(`publish:${input.throughSeq}`);
      return { status: "published", processedThroughSeq: input.throughSeq };
    },
  };
  try {
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: "checkpoint-test",
      workflowsPath: new URL("./room-checkpoint.ts", import.meta.url).pathname,
      activities,
    });
    await worker.runUntil(() =>
      env.client.workflow.execute("roomCheckpoint", {
        workflowId: randomUUID(),
        taskQueue: "checkpoint-test",
        args: [{ workspaceId: "workspace", roomId: "room" }],
      }),
    );
    expect(order).toEqual(["maintain:500", "maintain:1000", "maintain:1001", "publish:1001"]);
    expect(inspections).toBe(12);
  } finally {
    await env.teardown();
  }
});
