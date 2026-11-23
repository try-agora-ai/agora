import {
  CALL_ENDED_SIGNAL,
  CALL_LINE_SIGNAL,
  CALL_SESSION_WORKFLOW,
  CALL_SPEECH_ENDED_SIGNAL,
  RUN_TASK_QUEUE,
} from "@agora/contracts";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { createCallActivities } from "../activities/calls.ts";
import { startTemporal } from "../testing/temporal.ts";
import { callWorkflowsPath } from "../worker.ts";

// #1217: the call's workflow with fake activities. A reply handed to the voice bridge holds the next turn until the
// bridge says it ended: one agent speaks at a time, and a person who cut it is answered at once.

type CallActivities = ReturnType<typeof createCallActivities>;

let env: TestWorkflowEnvironment;
beforeAll(async () => {
  env = await startTemporal();
});
afterAll(async () => {
  await env?.teardown();
});

const start = { callId: "0199e5c2-0000-7000-8000-121700000001", workspaceId: "0199e5c2-0000-7000-8000-121700000000" };
const RUN = "0199e5c2-0000-7000-8000-1217000000aa";

// fails if: the workflow takes the next line while the agent still speaks (two agents at once), or never takes it
it("takes the next line only once the voice bridge says the reply before it ended", async () => {
  const turns: Array<number | null> = [];
  const handed: string[] = [];
  const activities: CallActivities = {
    writeCallNotes: async () => ({ status: "skipped" }),
    takeCallTurn: async (input) => {
      turns.push(input.seq);
      return input.seq === 1
        ? { kind: "speak", callAgentId: "0199e5c2-0000-7000-8000-1217000000cc", runId: RUN }
        : { kind: "listen", questionPending: false };
    },
    speakCallReply: async (input) => {
      handed.push(input.runId);
      return { status: "handed", maxMs: 60_000 };
    },
    giveUpCallRun: async () => ({ status: "stopped" }),
  };
  const worker = await Worker.create({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    taskQueue: RUN_TASK_QUEUE,
    workflowsPath: callWorkflowsPath,
    activities,
  });
  await worker.runUntil(async () => {
    const handle = await env.client.workflow.start(CALL_SESSION_WORKFLOW, {
      workflowId: `session_test_${start.callId}`,
      taskQueue: RUN_TASK_QUEUE,
      args: [start],
    });
    await handle.signal(CALL_LINE_SIGNAL, 1);
    await expect.poll(() => handed, { timeout: 20_000 }).toEqual([RUN]);

    // A person speaks while the agent still does: the line waits for the reply's end.
    await handle.signal(CALL_LINE_SIGNAL, 2);
    await handle.signal(CALL_SPEECH_ENDED_SIGNAL, "0199e5c2-0000-7000-8000-1217000000ff");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(turns).toEqual([1]);

    await handle.signal(CALL_SPEECH_ENDED_SIGNAL, RUN);
    await expect.poll(() => turns, { timeout: 20_000 }).toEqual([1, 2]);
    await handle.signal(CALL_ENDED_SIGNAL);
    await handle.result();
  });
});
