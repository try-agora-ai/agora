import { Connection, ServiceError, TimeoutFailure, WorkflowFailedError } from "@temporalio/client";
import { expect, it } from "vitest";
import { temporalClient } from "./short-workflow.ts";
import { createTemporalDraftRewriter } from "./temporal-draft-rewriter.ts";

// #709 (d), ADR-0084: the API's ask for a draft's rewrite, with a client that answers as Temporal would and no server.
// The way through a real workflow and activity is tested on the Run Worker (`draft-rewrite.wf.test.ts`).

const options = { address: "127.0.0.1:7233", namespace: "default" };
const ask = (requestId: string) => ({ workspaceId: "w1", roomId: "room1", userId: "user1", requestId });

/** A Temporal client whose workflow ends as `ends` says, keeping each start. */
function temporalThat(ends: () => Promise<unknown>) {
  const started: Array<{ workflowType: string; options: Record<string, unknown> }> = [];
  let closed = false;
  const client = {
    workflow: {
      execute: (workflowType: string, start: Record<string, unknown>) => {
        started.push({ workflowType, options: start });
        return ends();
      },
    },
    connection: {
      close: async () => {
        closed = true;
      },
    },
  };
  return { client, started, closed: () => closed };
}

// fails if: the ask starts another workflow, on another queue, with more than the ids, or with no deadline of its own
it("a rewrite is asked by the draft's workflow on the runs' queue, with the ids only, and waits at most 30 s", async () => {
  const temporal = temporalThat(async () => undefined);
  const rewriter = createTemporalDraftRewriter(options, temporal.client);

  await expect(rewriter.rewrite(ask("r1"))).resolves.toBe(true);
  await rewriter.rewrite(ask("r2"));

  expect(temporal.started.map((start) => start.workflowType)).toEqual(["draftRewriteWorkflow", "draftRewriteWorkflow"]);
  expect(temporal.started[0]?.options).toEqual({
    workflowId: expect.stringMatching(/^draft-rewrite-[0-9a-f-]{36}$/),
    taskQueue: "agent-runs",
    args: [ask("r1")],
    workflowExecutionTimeout: "30 seconds",
  });
  // Each ask is a workflow of its own: the same id twice would be refused, or answered by the first.
  expect(temporal.started[1]?.options.workflowId).not.toBe(temporal.started[0]?.options.workflowId);
});

// fails if: a workflow that timed out or failed, or a Temporal that cannot be reached, rejects instead of saying no
// rewrite came
it.each([
  [
    "the workflow timed out",
    new WorkflowFailedError(
      "Workflow execution timed out",
      new TimeoutFailure("timed out", undefined, "START_TO_CLOSE"),
      "TIMEOUT",
    ),
  ],
  ["the workflow failed", new WorkflowFailedError("Workflow execution failed", undefined, "NON_RETRYABLE_FAILURE")],
  ["Temporal cannot be reached", new ServiceError("Failed to connect before the deadline")],
])("when %s, no rewrite came", async (_, error) => {
  const rewriter = createTemporalDraftRewriter(options, temporalThat(() => Promise.reject(error)).client);

  await expect(rewriter.rewrite(ask("r1"))).resolves.toBe(false);
});

// fails if: the shutdown leaves the connection to Temporal open
it("closing the rewriter closes its connection", async () => {
  const temporal = temporalThat(async () => undefined);

  await createTemporalDraftRewriter(options, temporal.client).close();

  expect(temporal.closed()).toBe(true);
});

// fails if: the client goes to another address or namespace, or to Temporal Cloud without TLS, or uses TLS locally
it.each([
  [{ ...options, apiKey: "key_1" }, true, "key_1"],
  [options, false, undefined],
])("the client of %j goes over TLS: %s", async (given, secure, apiKey) => {
  const client = temporalClient(given);
  const connection = client.connection;
  if (!(connection instanceof Connection)) throw new Error("not a connection of the gRPC client");

  expect([client.options.namespace, connection.options.address]).toEqual(["default", "127.0.0.1:7233"]);
  // The SDK keeps the API key it was given, outside its declared options.
  const key = "apiKey" in connection.options ? connection.options.apiKey : undefined;
  expect([connection.options.credentials._isSecure(), key]).toEqual([secure, apiKey]);
  await connection.close();
});
