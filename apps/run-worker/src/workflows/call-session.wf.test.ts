import { CALL_ENDED_SIGNAL, CALL_LINE_SIGNAL, CALL_SESSION_WORKFLOW, RUN_TASK_QUEUE } from "@agora/contracts";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { createCallActivities } from "../activities/calls.ts";
import { startTemporal } from "../testing/temporal.ts";
import { workflowsPath } from "../worker.ts";

// #1043 (voice latency): the call's workflow with fake activities. It asks for the reply once, with the time it waits
// until, and the activity waits on the Room's notice; a run past that wait is given up, freeing its agent.

type CallActivities = ReturnType<typeof createCallActivities>;

let env: TestWorkflowEnvironment;
beforeAll(async () => {
  env = await startTemporal();
});
afterAll(async () => {
  await env?.teardown();
});

let calls = 0;
const start = () => {
  calls += 1;
  const n = String(calls).padStart(4, "0");
  return { callId: `0199e5c2-0000-7000-8000-10430000${n}`, workspaceId: "0199e5c2-0000-7000-8000-104300000000" };
};

type Recorded = { name: string; input: Record<string, unknown> };

/** The call's activities faked: each records what it got; the test scripts the turn and the reply. */
function fakeActivities(script: {
  turn: (seq: number | null, mayStart: boolean) => Awaited<ReturnType<CallActivities["takeCallTurn"]>>;
  speak: () => Awaited<ReturnType<CallActivities["speakCallReply"]>>;
}) {
  const recorded: Recorded[] = [];
  const record = (name: string, input: object) => recorded.push({ name, input: { ...input } });
  const activities: CallActivities = {
    abandonUnjoinedBots: async (input) => {
      record("abandonUnjoinedBots", input);
      return { abandoned: 0 };
    },
    reconcileCall: async (input) => {
      record("reconcileCall", input);
      return { active: true };
    },
    writeCallNotes: async (input) => {
      record("writeCallNotes", input);
      return { status: "skipped" };
    },
    takeCallTurn: async (input) => {
      record("takeCallTurn", input);
      return script.turn(input.seq, input.mayStart);
    },
    speakCallReply: async (input) => {
      record("speakCallReply", input);
      return script.speak();
    },
    giveUpCallRun: async (input) => {
      record("giveUpCallRun", input);
      return { status: "stopped" };
    },
  };
  return { activities, recorded };
}

async function runCall(activities: CallActivities, lines: number[], until: () => boolean): Promise<void> {
  const worker = await Worker.create({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    taskQueue: RUN_TASK_QUEUE,
    workflowsPath,
    activities,
  });
  await worker.runUntil(async () => {
    const begun = start();
    const handle = await env.client.workflow.start(CALL_SESSION_WORKFLOW, {
      workflowId: `session_test_${begun.callId}`,
      taskQueue: RUN_TASK_QUEUE,
      args: [begun],
    });
    for (const seq of lines) await handle.signal(CALL_LINE_SIGNAL, seq);
    await expect.poll(until, { timeout: 20_000 }).toBe(true);
    await handle.signal(CALL_ENDED_SIGNAL);
    await handle.result();
  });
}

const RUN = "0199e5c2-0000-7000-8000-104399999999";

// fails if: the workflow polls for the reply, or a run past the wait keeps working and holds its agent's place
it("a reply that never comes is waited for once, until a deadline, and its run is then given up", async () => {
  const { activities, recorded } = fakeActivities({
    turn: () => ({ kind: "speak", callAgentId: "agent-in-call", runId: RUN }),
    speak: () => ({ status: "working" }),
  });

  await runCall(activities, [7], () => recorded.some((one) => one.name === "giveUpCallRun"));

  const speaks = recorded.filter((one) => one.name === "speakCallReply");
  expect(speaks.length).toBe(1);
  expect(typeof speaks[0]?.input.replyBy).toBe("number");
  expect(recorded.filter((one) => one.name === "giveUpCallRun").map((one) => one.input.runId)).toEqual([RUN]);
});
