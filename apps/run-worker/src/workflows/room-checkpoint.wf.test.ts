import { randomUUID } from "node:crypto";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, it } from "vitest";
import { temporalExecutable } from "../../../../tests/config.ts";
import type { createCheckpointActivities } from "../activities/room-checkpoint.ts";
import type { createMemoryActivities } from "../activities/room-memory.ts";

// fails if: a failing activity retries forever or exhausted retries resume without a six-hour cooling period
it("caps failed maintenance attempts and exposes a content-free failure while waiting six hours", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping({
    server: { executable: temporalExecutable("time-skipping") },
  });
  let attempts = 0;
  let published = false;
  const activities: ReturnType<typeof createCheckpointActivities> & ReturnType<typeof createMemoryActivities> = {
    inspectRoomCheckpoint: async () => (published ? null : { throughSeq: 10, maintenanceThroughSeq: 0, delayMs: 0 }),
    maintainRoomMemory: async () => {
      attempts++;
      if (attempts <= 5) throw ApplicationFailure.retryable("Maintenance unavailable", "ModelUnavailable");
      return { status: "processed", admitted: 0, replayed: false, processedThroughSeq: 10 };
    },
    publishRoomCheckpoint: async () => {
      published = true;
      return { status: "published", processedThroughSeq: 10 };
    },
  };
  try {
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: "checkpoint-failure-test",
      workflowsPath: new URL("./room-checkpoint.ts", import.meta.url).pathname,
      activities,
    });
    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start("roomCheckpoint", {
        workflowId: randomUUID(),
        taskQueue: "checkpoint-failure-test",
        args: [{ workspaceId: "workspace", roomId: "room" }],
      });
      try {
        await env.sleep("5 minutes");
        const history = await handle.fetchHistory();
        const scheduled = history.events?.filter((event) => event.activityTaskScheduledEventAttributes) ?? [];
        expect(
          scheduled.every((event) => event.activityTaskScheduledEventAttributes?.retryPolicy?.maximumAttempts === 5),
        ).toBe(true);
        expect(attempts).toBe(5);
        expect(await handle.query("checkpointStatus")).toEqual({ status: "failed", reason: "attempts_exhausted" });
        await env.sleep("5 hours");
        expect(attempts).toBe(5);
        expect(published).toBe(false);
        await env.sleep("1 hour");
        await handle.result();
        expect(attempts).toBe(6);
        expect(published).toBe(true);
        const completed = await handle.fetchHistory();
        expect(
          completed.events?.some(
            (event) => Number(event.timerStartedEventAttributes?.startToFireTimeout?.seconds) === 21_600,
          ),
        ).toBe(true);
      } finally {
        if (!published) {
          await handle.cancel();
          await handle.result().catch(() => undefined);
        }
      }
    });
  } finally {
    await env.teardown();
  }
});

// fails if: the workflow publishes before admission, skips continuity, or exceeds the maintainer's 500-event range
it("waits for its checkpoint and maintains bounded ranges before publication", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping({
    server: { executable: temporalExecutable("time-skipping") },
  });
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

// fails if: a maintenance paused out of credits is followed by a publication, or the workflow gives up instead of
// inspecting again once credits came in (#1338)
it("out of credits, it publishes nothing and takes the batch again at the next inspection", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping({
    server: { executable: temporalExecutable("time-skipping") },
  });
  const steps: string[] = [];
  let published = false;
  const activities: ReturnType<typeof createCheckpointActivities> & ReturnType<typeof createMemoryActivities> = {
    inspectRoomCheckpoint: async () => (published ? null : { throughSeq: 10, maintenanceThroughSeq: 0, delayMs: 0 }),
    maintainRoomMemory: async () => {
      steps.push("maintain");
      return steps.length === 1
        ? { status: "out_of_credits", admitted: 0, replayed: false, processedThroughSeq: null }
        : { status: "processed", admitted: 0, replayed: false, processedThroughSeq: 10 };
    },
    publishRoomCheckpoint: async () => {
      steps.push("publish");
      published = true;
      return { status: "published", processedThroughSeq: 10 };
    },
  };
  try {
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: "checkpoint-credits-test",
      workflowsPath: new URL("./room-checkpoint.ts", import.meta.url).pathname,
      activities,
    });
    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start("roomCheckpoint", {
        workflowId: randomUUID(),
        taskQueue: "checkpoint-credits-test",
        args: [{ workspaceId: "workspace", roomId: "room" }],
      });
      await handle.result();
    });
    expect(steps).toEqual(["maintain", "maintain", "publish"]);
  } finally {
    await env.teardown();
  }
});
