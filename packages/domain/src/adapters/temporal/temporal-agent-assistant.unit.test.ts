import { expect, it } from "vitest";
import { createTemporalAgentAssistant } from "./temporal-agent-assistant.ts";

// #761, ADR-0083: the API's ask to Metis, with a client that answers as Temporal would and no server. The way through
// a real workflow and activity is tested on the Run Worker (`agent-assist.wf.test.ts`).

const options = { address: "127.0.0.1:7233", namespace: "default" };
const ask = { workspaceId: "w1", userId: "user1", requestId: "q1" };

// fails if: the ask starts another workflow, on another queue, with more than the ids, with no deadline of its own, or
// a Temporal that fails is not told as no answer; or closing leaves the connection open
it("Metis is asked by its workflow on the runs' queue, with the ids only, waiting at most 55 s", async () => {
  const started: Array<{ workflowType: string; options: Record<string, unknown> }> = [];
  let closed = false;
  let fails = false;
  const client = {
    workflow: {
      execute: async (workflowType: string, start: Record<string, unknown>) => {
        started.push({ workflowType, options: start });
        if (fails) throw new Error("timed out");
      },
    },
    connection: {
      close: async () => {
        closed = true;
      },
    },
  };
  const assistant = createTemporalAgentAssistant(options, client);

  await expect(assistant.assist(ask)).resolves.toBe(true);
  fails = true;
  await expect(assistant.assist(ask)).resolves.toBe(false);
  await assistant.close();

  expect(started[0]).toEqual({
    workflowType: "agentAssistWorkflow",
    options: {
      workflowId: expect.stringMatching(/^agent-assist-[0-9a-f-]{36}$/),
      taskQueue: "agent-runs",
      args: [ask],
      workflowExecutionTimeout: "55 seconds",
    },
  });
  expect(closed).toBe(true);
});
