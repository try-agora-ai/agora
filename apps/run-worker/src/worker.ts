import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { RUN_TASK_QUEUE, toPublicId } from "@agora/contracts";
import { inRun, workflowSpans } from "@agora/telemetry";
import type { Context as ActivityContext } from "@temporalio/activity";
import {
  makeWorkflowExporter,
  OpenTelemetryActivityInboundInterceptor,
} from "@temporalio/interceptors-opentelemetry-v2/lib/worker/index.js";
import type { ActivityExecuteInput, ActivityInboundCallsInterceptor, Next } from "@temporalio/worker";
import { type NativeConnection, Worker } from "@temporalio/worker";
import { createAgentAssistActivities } from "./activities/agent-assists.ts";
import { createCallActivitiesIfConfigured } from "./activities/calls.ts";
import { createChatTurnActivities } from "./activities/chat-turns.ts";
import { createDraftActivities } from "./activities/draft-rewrites.ts";
import { createActivities, createApprovalActivities } from "./activities/index.ts";
import { createCheckpointActivities } from "./activities/room-checkpoint.ts";
import { createMemoryActivities } from "./activities/room-memory.ts";
import { createRoutineActivities, type RoutineActivityDeps } from "./activities/routines.ts";
import { createToolActivities } from "./activities/tool-operations.ts";
import { readAgoraHelp } from "./agora-help.ts";
import type { RunSettings } from "./config.ts";
import { tracedAgentRuntime } from "./traced-agent-runtime.ts";

/** The workflows from source, bundled when the worker starts: in development and in tests. */
export const workflowsPath = fileURLToPath(new URL("./workflows/index.ts", import.meta.url));
/** #1070: the same and a call's, for a worker with the meeting bot. */
export const callWorkflowsPath = fileURLToPath(new URL("./workflows/with-calls.ts", import.meta.url));

/** The names of the bundles the build writes next to the worker (`bundle-workflows.ts`), without and with calls. */
export const workflowBundles = { plain: "workflow-bundle.js", calls: "workflow-bundle-calls.js" } as const;

/**
 * #1070: the workflows a worker loads. A worker without the meeting bot does not have a call's, so none can run there.
 * The image carries both bundles in `bundleDir`; from source they are bundled when the worker starts.
 */
export function workflowsFor(calls: boolean, bundleDir: URL): RunWorkerOptions["workflows"] {
  const bundle = fileURLToPath(new URL(calls ? workflowBundles.calls : workflowBundles.plain, bundleDir));
  if (existsSync(bundle)) return { workflowBundle: { codePath: bundle } };
  return { workflowsPath: calls ? callWorkflowsPath : workflowsPath };
}

/**
 * ADR-0033: the part of Temporal's OpenTelemetry interceptor that runs in the workflows' sandbox, bundled with them.
 * It continues the trace the workflow's headers carry and passes it on to the child workflows and the activities.
 */
export const workflowInterceptorModules = [
  createRequire(import.meta.url).resolve("@temporalio/interceptors-opentelemetry-v2/lib/workflow-interceptors"),
];

/**
 * #22: an activity of a run's workflow runs as part of the run, so every span it opens (Postgres, the model's call)
 * carries the run's id. The workflow's id is the run's (`run_…`); the queue's activities belong to no one run. #233:
 * the run's activities take its request first, which says the run it repeats when "Try again" launched it.
 */
class RunActivityInboundInterceptor implements ActivityInboundCallsInterceptor {
  readonly #context: ActivityContext;

  constructor(context: ActivityContext) {
    this.#context = context;
  }

  execute(input: ActivityExecuteInput, next: Next<ActivityInboundCallsInterceptor, "execute">): Promise<unknown> {
    const workflowId = this.#context.info.workflowExecution?.workflowId;
    if (!workflowId?.startsWith("run_")) return next(input);
    const [request] = input.args;
    const retryOf =
      typeof request === "object" && request !== null && "retryOf" in request && typeof request.retryOf === "string"
        ? toPublicId("run", request.retryOf)
        : undefined;
    return inRun(workflowId, () => next(input), retryOf);
  }
}

export type RunWorkerOptions = {
  connection: NativeConnection;
  namespace: string;
  deps: RoutineActivityDeps;
  settings: RunSettings;
  subscriptions?: Parameters<typeof tracedAgentRuntime>[1];
  /** #1225 (ADR-0141): whether the agent runtime sends the catalog's models through the LLM gateway. */
  llmGateway?: boolean;
  /**
   * #18, item 9: the SDK groups heartbeats and sends one at most this often; a cancellation reaches the activity
   * only in the answer to one. Temporal's default (0.8 × the heartbeat timeout) makes it take some 22 seconds.
   */
  maxHeartbeatThrottleMs: number;
  /** How long a shutdown waits for activities in flight before it cancels them (`workerShutdown`). */
  shutdownGraceMs: number;
  /** The workflows bundled ahead by the build (the image), or their source. */
  workflows: { workflowBundle: { codePath: string } | { code: string } } | { workflowsPath: string };
  identity?: string;
};

/** The run worker: the workflows and activities of runs, on their own task queue (#18, item 3). */
export function createRunWorker(options: RunWorkerOptions): Promise<Worker> {
  return Worker.create({
    connection: options.connection,
    namespace: options.namespace,
    taskQueue: RUN_TASK_QUEUE,
    activities: {
      ...createActivities(
        {
          ...options.deps,
          agentRuntime: tracedAgentRuntime(options.deps.agentRuntime, options.subscriptions, {
            gateway: options.llmGateway === true,
          }),
          agoraHelp: readAgoraHelp(),
        },
        options.settings,
      ),
      // #386: the run's wait for an approval and its action.
      ...createApprovalActivities(options.deps, options.settings),
      // #642: the operations of a Tool connected by OAuth, for the API.
      ...createToolActivities(options.deps),
      ...createMemoryActivities(options.deps),
      ...createCheckpointActivities(options.deps),
      // #1043: the turns of the agents in a call, and their voice; #1070, only when calls are configured.
      ...createCallActivitiesIfConfigured(options.deps),
      // #1328: the turn of a Room's agents after a message that @mentions none.
      ...createChatTurnActivities(options.deps),
      // ADR-0123: a Routine's firing, started by its Temporal Schedule.
      ...createRoutineActivities(options.deps),
      // #709 (d): a draft rewritten by the workspace's model.
      ...createDraftActivities({
        ...options.deps,
        agentRuntime: tracedAgentRuntime(options.deps.agentRuntime, options.subscriptions, {
          gateway: options.llmGateway === true,
        }),
      }),
      // #761: Metis in the agent's editor; #766, with the usage guide its "Agora help" Skill reads.
      ...createAgentAssistActivities({
        ...options.deps,
        agentRuntime: tracedAgentRuntime(options.deps.agentRuntime, options.subscriptions, {
          gateway: options.llmGateway === true,
        }),
        agoraHelp: readAgoraHelp(),
      }),
    },
    // ADR-0033: each activity runs in a span of the trace its workflow passed on, and the workflows' spans leave their
    // sandbox through the sink, to the same processor as every other span. With the telemetry off, both are inert.
    interceptors: {
      // A bundle prebuilt by the build has the workflow module in it already (`bundle-workflows.ts`).
      ...("workflowsPath" in options.workflows ? { workflowModules: workflowInterceptorModules } : {}),
      // The first is the outermost: the activity's span opens inside its run.
      activity: [
        (context) => ({ inbound: new RunActivityInboundInterceptor(context) }),
        (context) => ({ inbound: new OpenTelemetryActivityInboundInterceptor(context) }),
      ],
    },
    sinks: { exporter: makeWorkflowExporter(workflowSpans().processor, workflowSpans().resource) },
    maxHeartbeatThrottleInterval: options.maxHeartbeatThrottleMs,
    shutdownGraceTime: options.shutdownGraceMs,
    ...(options.identity === undefined ? {} : { identity: options.identity }),
    ...options.workflows,
  });
}
