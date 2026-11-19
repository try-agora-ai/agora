import {
  AGENT_QUEUE_WORKFLOW,
  agentQueueWorkflowId,
  ENQUEUE_RUN_SIGNAL,
  RUN_TASK_QUEUE,
  type RunRequest,
  runWorkflowId,
} from "@agora/contracts";
import { workflowSpans } from "@agora/telemetry";
import { Client, type WorkflowClientInterceptor } from "@temporalio/client";
import { defaultPayloadConverter } from "@temporalio/common";
import { makeWorkflowExporter } from "@temporalio/interceptors-opentelemetry-v2/lib/worker/index.js";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, it } from "vitest";
import { temporalExecutable } from "../../../../tests/config.ts";
import type { RunActivities } from "../activities/index.ts";
import { defaultSettings, noApprovals } from "../testing/temporal.ts";
import { workflowInterceptorModules } from "../worker.ts";

const workflowsPath = fileURLToPath(new URL("../testing/legacy-workflows.ts", import.meta.url));

// #196: the agent's queue continues as new when Temporal suggests it, and a run still waiting then starts in the trace
// of the request that asked for it, as one that did not wait (ADR-0033). The server suggests continuing as new after
// every event, so the queue continues after each run it starts.

// The header Temporal's OpenTelemetry interceptor carries the trace in, and the W3C `traceparent` in it.
const TRACE_HEADER = "_tracer-data";

let continuing: TestWorkflowEnvironment;
// A server with Temporal's default limits, where the queue does not continue as new in these tests.
let uncontinued: TestWorkflowEnvironment;
beforeAll(async () => {
  [continuing, uncontinued] = await Promise.all([
    TestWorkflowEnvironment.createLocal({
      server: {
        executable: temporalExecutable(),
        extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=1"],
      },
    }),
    TestWorkflowEnvironment.createLocal({ server: { executable: temporalExecutable() } }),
  ]);
});
afterAll(async () => {
  await Promise.all([continuing?.teardown(), uncontinued?.teardown()]);
});

/**
 * A client whose every signal goes in the trace `traceparent()` names when it is sent, as the API's do: the header is
 * the one the API's interceptor writes.
 */
function clientSending(env: TestWorkflowEnvironment, traceparent: () => string): Client {
  const traced = <T extends { headers: Record<string, unknown> }>(input: T): T => ({
    ...input,
    headers: { ...input.headers, [TRACE_HEADER]: defaultPayloadConverter.toPayload({ traceparent: traceparent() }) },
  });
  const interceptor: WorkflowClientInterceptor = {
    signal: (input, next) => next(traced(input)),
    signalWithStart: (input, next) => next(traced(input)),
  };
  return new Client({
    connection: env.connection,
    namespace: env.namespace ?? "default",
    interceptors: { workflow: [interceptor] },
  });
}

/** The trace id the run's workflow was started in, from the header of its first event. */
async function traceOfRun(env: TestWorkflowEnvironment, runId: string): Promise<string | undefined> {
  const history = await env.client.workflow.getHandle(runWorkflowId(runId)).fetchHistory();
  const header = history.events?.[0]?.workflowExecutionStartedEventAttributes?.header?.fields?.[TRACE_HEADER];
  if (!header) return undefined;
  return defaultPayloadConverter.fromPayload<{ traceparent?: string }>(header).traceparent?.split("-")[1];
}

/** The arguments each execution of the queue started with, from `runId` along the chain of its continuations. */
async function inputsOfQueue(
  env: TestWorkflowEnvironment,
  workflowId: string,
  runId: string | undefined,
): Promise<unknown[][]> {
  const inputs: unknown[][] = [];
  for (let next = runId; next; ) {
    const events = (await env.client.workflow.getHandle(workflowId, next).fetchHistory()).events ?? [];
    const payloads = events[0]?.workflowExecutionStartedEventAttributes?.input?.payloads ?? [];
    inputs.push(payloads.map((payload) => defaultPayloadConverter.fromPayload(payload)));
    next = events.at(-1)?.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId ?? undefined;
  }
  return inputs;
}

/** The activities of a run that posts its reply: a run's start is all this test looks at. */
const postingActivities: RunActivities = {
  ...noApprovals(() => postingActivities),
  runSettings: async () => defaultSettings(),
  markRunWorking: async () => undefined,
  generateReply: async () => ({
    kind: "reply",
    text: "Friday.",
    usage: {
      known: true,
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 1500,
      costUsd: 0.006,
    },
    cost: { microUsd: 6000, complete: true },
  }),
  postReply: async () => ({ outcome: "posted" }),
  beginGeneration: async () => ({ permissionsVersion: 1 }),
  beginRedoneGeneration: async () => ({ permissionsVersion: 1 }),
  postGatedReply: async () => ({ outcome: "posted" }),
  postGatedReplyV2: async () => ({ outcome: "posted" }),
  postGatedReplyV3: async () => ({ outcome: "posted" }),
  endCancelledRun: async () => ({ outcome: "partial_posted" }),
  endRun: async (_request, outcome) => ({ outcome }),
  checkReply: async () => undefined,
};

/** Run `n` of the agent `agent`'s queue: only ids, as every run request. */
const request = (agent: number, n: number): RunRequest => ({
  runId: `0199e5c2-0000-7000-8000-0000001960${agent}${n}`,
  roomId: "0199e5c2-0000-7000-8000-000000196100",
  agentId: `0199e5c2-0000-7000-8000-00000019620${agent}`,
  workspaceId: "0199e5c2-0000-7000-8000-000000196300",
  requestedBy: "0199e5c2-0000-7000-8000-000000196400",
  role: "member",
});

/** The trace of each of the three requests the tests send, in order. */
const traces = [
  "0af7651916cd43dd8448eb211c80319a",
  "1bf7651916cd43dd8448eb211c80319b",
  "2cf7651916cd43dd8448eb211c80319c",
];

/**
 * The three requests for the agent `agent` (by default its runs 1, 2 and 3), each in its own trace, sent while no
 * worker runs: they wait in the queue's first task, and on `env` two of them are still waiting when it continues as
 * new. Resolves once the runs are done, with the trace each request's run started in and the arguments of each
 * execution of the queue.
 */
async function continuedQueue(
  agent: number,
  { runs = [1, 2, 3], on: env = continuing }: { runs?: number[]; on?: TestWorkflowEnvironment } = {},
) {
  const requests = runs.map((n) => request(agent, n));
  let sent = 0;
  const client = clientSending(env, () => `00-${traces[sent]}-00f067aa0ba902b7-01`);
  const queueId = agentQueueWorkflowId(requests[0]?.roomId ?? "", requests[0]?.agentId ?? "");
  let firstRunId: string | undefined;
  for (const run of requests) {
    const handle = await client.workflow.signalWithStart(AGENT_QUEUE_WORKFLOW, {
      workflowId: queueId,
      taskQueue: RUN_TASK_QUEUE,
      args: [],
      signal: ENQUEUE_RUN_SIGNAL,
      signalArgs: [run],
    });
    firstRunId ??= handle.signaledRunId;
    sent += 1;
  }
  const worker = await Worker.create({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    taskQueue: RUN_TASK_QUEUE,
    workflowsPath,
    activities: postingActivities,
    // ADR-0033: the interceptor that carries the trace in the workflows, as the worker runs it.
    interceptors: { workflowModules: workflowInterceptorModules },
    sinks: { exporter: makeWorkflowExporter(workflowSpans().processor, workflowSpans().resource) },
  });
  await worker.runUntil(async () => {
    for (const run of requests) {
      const handle = env.client.workflow.getHandle(runWorkflowId(run.runId));
      // The queue starts the run some time after the test sent it.
      await expect
        .poll(
          () =>
            handle.describe().then(
              () => true,
              () => false,
            ),
          { timeout: 30_000 },
        )
        .toBe(true);
      await handle.result();
    }
  });
  // Continued once more after the last run, the queue waits, empty, for the next one; one that did not continue ended.
  const queue = env.client.workflow.getHandle(queueId);
  if ((await queue.describe()).status.name === "RUNNING") await queue.terminate();
  return {
    requests,
    started: await Promise.all(requests.map((run) => traceOfRun(env, run.runId))),
    inputs: await inputsOfQueue(env, queueId, firstRunId),
  };
}

// fails if: a run that waits in the queue while it continues as new starts in the trace of the queue, or of another
// request, instead of its own
it("after the queue continues as new, each waiting run starts in the trace of the request that asked for it", async () => {
  const { requests, started, inputs } = await continuedQueue(1);

  // The queue did continue after each run, with the runs still waiting.
  expect(inputs.map(([waiting = []]) => waiting)).toEqual([[], requests.slice(1), requests.slice(2), []]);
  expect(started).toEqual(traces);
});

// fails if: the state the queue continues with carries anything beyond the waiting runs' ids and the W3C traceparent of
// each one's request: a message's text, a name, a span's attributes
it("the state the queue continues with holds the waiting runs' ids and each one's traceparent, nothing else", async () => {
  const { requests, inputs } = await continuedQueue(2);
  const [, second, third] = requests;
  const traceparent = (trace: string | undefined) => expect.stringMatching(new RegExp(`^00-${trace}-[0-9a-f]{16}-01$`));

  expect(inputs).toEqual([
    [],
    [
      requests.slice(1),
      { [second?.runId ?? ""]: traceparent(traces[1]), [third?.runId ?? ""]: traceparent(traces[2]) },
    ],
    [requests.slice(2), { [third?.runId ?? ""]: traceparent(traces[2]) }],
    [[], {}],
  ]);
});

// fails if: a run sent again while it waits, as a relaunch can (ADR-0034), starts in the trace of the request that sent
// it again instead of the one that first asked for it, once the queue continues as new
it.each([
  ["after the queue continues as new", () => continuing],
  ["when the queue does not continue", () => uncontinued],
])("a run sent again while it waits keeps the trace of its first request, %s", async (_, on) => {
  const { started } = await continuedQueue(3, { runs: [1, 2, 2], on: on() });

  expect(started).toEqual([traces[0], traces[1], traces[1]]);
});

import { fileURLToPath } from "node:url";
