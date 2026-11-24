import {
  CALL_ENDED_SIGNAL,
  CALL_LINE_SIGNAL,
  CALL_SESSION_WORKFLOW,
  CALL_SPEECH_ENDED_SIGNAL,
  RUN_TASK_QUEUE,
} from "@agora/contracts";
import { createTemporalCallSessions } from "@agora/domain";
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

/** A worker of the call's workflow with these activities, for the length of `run`. */
async function withWorker(activities: CallActivities, run: () => Promise<void>) {
  const worker = await Worker.create({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    taskQueue: RUN_TASK_QUEUE,
    workflowsPath: callWorkflowsPath,
    activities,
  });
  await worker.runUntil(run);
}

const quietActivities = (turns: Array<number | null>, notes: string[]): CallActivities => ({
  writeCallNotes: async (input) => {
    notes.push(input.callId);
    return { status: "skipped" };
  },
  takeCallTurn: async (input) => {
    turns.push(input.seq);
    return { kind: "listen", questionPending: false };
  },
  speakCallReply: async () => ({ status: "ended" }),
  giveUpCallRun: async () => ({ status: "stopped" }),
});

// fails if: a question waiting for a person is looked at again only after the old fixed tick (11 s), not when the turn
// said it falls due (#1307: about 2 s)
it("ticks when the turn says a waiting question falls due", async () => {
  const turns: Array<number | null> = [];
  const begun = { ...start, callId: "0199e5c2-0000-7000-8000-121700000009" };
  const activities: CallActivities = {
    ...quietActivities([], []),
    takeCallTurn: async (input) => {
      turns.push(input.seq);
      return input.seq === 1
        ? { kind: "listen", questionPending: true, waitMs: 300 }
        : { kind: "listen", questionPending: false };
    },
  };
  await withWorker(activities, async () => {
    const handle = await env.client.workflow.start(CALL_SESSION_WORKFLOW, {
      workflowId: `session_test_${begun.callId}`,
      taskQueue: RUN_TASK_QUEUE,
      args: [begun],
    });
    await handle.signal(CALL_LINE_SIGNAL, 1);
    await expect.poll(() => turns, { timeout: 5_000 }).toEqual([1, null]);
    await handle.signal(CALL_ENDED_SIGNAL);
    await handle.result();
  });
});

// fails if: who is in the call, told with a line, does not reach that turn and the tick after it (#1307)
it("hands each turn who the line said was in the call, the tick after it too", async () => {
  const seen: Array<{ seq: number | null; people?: string[] }> = [];
  const begun = { ...start, callId: "0199e5c2-0000-7000-8000-121700000010" };
  const activities: CallActivities = {
    ...quietActivities([], []),
    takeCallTurn: async (input) => {
      seen.push({ seq: input.seq, ...(input.people && { people: input.people }) });
      return input.seq === 1
        ? { kind: "listen", questionPending: true, waitMs: 300 }
        : { kind: "listen", questionPending: false };
    },
  };
  await withWorker(activities, async () => {
    const handle = await env.client.workflow.start(CALL_SESSION_WORKFLOW, {
      workflowId: `session_test_${begun.callId}`,
      taskQueue: RUN_TASK_QUEUE,
      args: [begun],
    });
    await handle.signal(CALL_LINE_SIGNAL, 1, ["0199e5c2-0000-7000-8000-1217000000a1"]);
    await expect
      .poll(() => seen, { timeout: 5_000 })
      .toEqual([
        { seq: 1, people: ["0199e5c2-0000-7000-8000-1217000000a1"] },
        { seq: null, people: ["0199e5c2-0000-7000-8000-1217000000a1"] },
      ]);
    await handle.signal(CALL_ENDED_SIGNAL);
    await handle.result();
  });
});

// fails if: a line told without who was in the call (the media server did not answer) gets an older line's people, or
// a line told again overwrites who was in the call for the tick after a newer one
it("hands each turn only the people told with its own line", async () => {
  const seen: Array<{ seq: number | null; people?: string[] }> = [];
  const begun = { ...start, callId: "0199e5c2-0000-7000-8000-121700000011" };
  const ADA = "0199e5c2-0000-7000-8000-1217000000a1";
  const BEA = "0199e5c2-0000-7000-8000-1217000000b2";
  const activities: CallActivities = {
    ...quietActivities([], []),
    takeCallTurn: async (input) => {
      seen.push({ seq: input.seq, ...(input.people && { people: input.people }) });
      return input.seq === 2
        ? { kind: "listen", questionPending: true, waitMs: 500 }
        : { kind: "listen", questionPending: false };
    },
  };
  await withWorker(activities, async () => {
    const handle = await env.client.workflow.start(CALL_SESSION_WORKFLOW, {
      workflowId: `session_test_${begun.callId}`,
      taskQueue: RUN_TASK_QUEUE,
      args: [begun],
    });
    await handle.signal(CALL_LINE_SIGNAL, 1, [ADA, BEA]);
    await expect.poll(() => seen.length, { timeout: 5_000 }).toBe(1);
    await handle.signal(CALL_LINE_SIGNAL, 2);
    await handle.signal(CALL_LINE_SIGNAL, 1, [BEA]);
    await expect
      .poll(() => seen, { timeout: 5_000 })
      .toEqual([{ seq: 1, people: [ADA, BEA] }, { seq: 2 }, { seq: null }]);
    await handle.signal(CALL_ENDED_SIGNAL);
    await handle.result();
  });
});

// fails if: a line carried into the next run (continue-as-new) loses who was in the call when it was told
it("keeps who was in the call with the lines it carries into its next run", async () => {
  const seen: Array<{ seq: number | null; people?: string[] }> = [];
  const begun = { ...start, callId: "0199e5c2-0000-7000-8000-121700000012" };
  const ADA = "0199e5c2-0000-7000-8000-1217000000a1";
  const activities: CallActivities = {
    ...quietActivities([], []),
    takeCallTurn: async (input) => {
      seen.push({ seq: input.seq, ...(input.people && { people: input.people }) });
      return { kind: "listen", questionPending: false };
    },
  };
  await withWorker(activities, async () => {
    const handle = await env.client.workflow.start(CALL_SESSION_WORKFLOW, {
      workflowId: `session_test_${begun.callId}`,
      taskQueue: RUN_TASK_QUEUE,
      args: [begun, [5], { presence: [[5, [ADA]]] }],
    });
    await handle.signal(CALL_LINE_SIGNAL, 6);
    await expect.poll(() => seen, { timeout: 5_000 }).toEqual([{ seq: 5, people: [ADA] }, { seq: 6 }]);
    await handle.signal(CALL_ENDED_SIGNAL);
    await handle.result();
  });
});

// fails if: a question still waiting when the workflow continued as new is never looked at again (no line comes)
it("keeps waiting for a question it carried into its next run, with no line pending", async () => {
  const seen: Array<number | null> = [];
  const begun = { ...start, callId: "0199e5c2-0000-7000-8000-121700000013" };
  await withWorker(quietActivities(seen, []), async () => {
    const handle = await env.client.workflow.start(CALL_SESSION_WORKFLOW, {
      workflowId: `session_test_${begun.callId}`,
      taskQueue: RUN_TASK_QUEUE,
      args: [begun, [], { questionPending: true, tickMs: 300 }],
    });
    await expect.poll(() => seen, { timeout: 5_000 }).toEqual([null]);
    await handle.signal(CALL_ENDED_SIGNAL);
    await handle.result();
  });
});

// fails if: a carried line whose people could not be read takes a later reading told with the same line again
it("keeps a carried line's failed reading of who was in the call", async () => {
  const seen: Array<{ seq: number | null; people?: string[] }> = [];
  const begun = { ...start, callId: "0199e5c2-0000-7000-8000-121700000014" };
  const activities: CallActivities = {
    ...quietActivities([], []),
    takeCallTurn: async (input) => {
      seen.push({ seq: input.seq, ...(input.people && { people: input.people }) });
      return { kind: "listen", questionPending: false };
    },
  };
  await withWorker(activities, async () => {
    const handle = await env.client.workflow.signalWithStart(CALL_SESSION_WORKFLOW, {
      workflowId: `session_test_${begun.callId}`,
      taskQueue: RUN_TASK_QUEUE,
      args: [begun, [5], { presence: [[5, null]] }],
      signal: CALL_LINE_SIGNAL,
      signalArgs: [5, ["0199e5c2-0000-7000-8000-1217000000a1"]],
    });
    await expect.poll(() => seen, { timeout: 5_000 }).toEqual([{ seq: 5 }]);
    await handle.signal(CALL_ENDED_SIGNAL);
    await handle.result();
  });
});

// fails if: a line told twice (the bridge sent its turn again) is taken twice, a second turn for the same moment
it("takes a line told twice only once", async () => {
  const turns: Array<number | null> = [];
  const begun = { ...start, callId: "0199e5c2-0000-7000-8000-121700000002" };
  await withWorker(quietActivities(turns, []), async () => {
    const handle = await env.client.workflow.start(CALL_SESSION_WORKFLOW, {
      workflowId: `session_test_${begun.callId}`,
      taskQueue: RUN_TASK_QUEUE,
      args: [begun],
    });
    await handle.signal(CALL_LINE_SIGNAL, 1);
    await expect.poll(() => turns, { timeout: 20_000 }).toEqual([1]);
    await handle.signal(CALL_LINE_SIGNAL, 1);
    await handle.signal(CALL_LINE_SIGNAL, 2);
    await expect.poll(() => turns, { timeout: 20_000 }).toEqual([1, 2]);
    await handle.signal(CALL_ENDED_SIGNAL);
    await handle.result();
  });
  expect(turns).toEqual([1, 2]);
});

// fails if: a call that ended before its workflow began leaves a workflow behind that waits forever, or a late start
// runs it again
it("a call told it ended before its workflow began writes its notes once, and a late start starts nothing", async () => {
  const notes: string[] = [];
  const callId = "0199e5c2-0000-7000-8000-121700000003";
  const sessions = createTemporalCallSessions({ address: env.address, namespace: env.namespace ?? "default" });
  try {
    await withWorker(quietActivities([], notes), async () => {
      await sessions.tellEnded({ callId, workspaceId: start.workspaceId });
      await expect.poll(() => notes, { timeout: 20_000 }).toEqual([callId]);
      await sessions.watch({ callId, workspaceId: start.workspaceId });
      await sessions.tellEnded({ callId, workspaceId: start.workspaceId });
    });
  } finally {
    await sessions.close();
  }
  expect(notes).toEqual([callId]);
});

// fails if: a call's notes paused out of credits are never asked again, or are written more than once once credits came
// in (#1338)
it("asks for the notes again while the workspace is out of credits, and stops once they are written", async () => {
  const begun = { ...start, callId: "0199e5c2-0000-7000-8000-133800000001" };
  let asked = 0;
  const activities: CallActivities = {
    ...quietActivities([], []),
    writeCallNotes: async () => {
      asked += 1;
      return asked < 3 ? { status: "out_of_credits", retryInMs: 50 } : { status: "written" };
    },
  };
  await withWorker(activities, async () => {
    const handle = await env.client.workflow.start(CALL_SESSION_WORKFLOW, {
      workflowId: `session_test_${begun.callId}`,
      taskQueue: RUN_TASK_QUEUE,
      args: [begun],
    });
    await handle.signal(CALL_ENDED_SIGNAL);
    await handle.result();
  });

  expect(asked).toBe(3);
});
