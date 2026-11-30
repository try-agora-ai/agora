import { runWorkflowId } from "@agora/contracts";
import type { AgentRuntime, OutputChecker } from "@agora/domain";
import { makeTestDeps } from "@agora/domain/testing";
import { defaultPayloadConverter, type Payload } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { bundleWorkflowCode, type Worker } from "@temporalio/worker";
import { expect } from "vitest";
import { temporalExecutable } from "../../../../tests/config.ts";
import type { RunActivities } from "../activities/index.ts";
import { loadConfig, type RunSettings } from "../config.ts";
import { createRunWorker, workflowInterceptorModules, workflowsPath } from "../worker.ts";

// #819: compiling the workflows takes seconds of CPU, and was most of this package's test time: each worker a test made
// compiled them again. One compilation per Vitest worker, made as the image's build makes it (`bundle-workflows.ts`).
let bundled: Promise<{ code: string }> | undefined;
const testWorkflows = async () => {
  bundled ??= bundleWorkflowCode({ workflowsPath, workflowInterceptorModules });
  return { workflowBundle: await bundled };
};

const defaults = () =>
  loadConfig({
    API_DATABASE_URL: "postgres://unused",
    REDIS_URL: "redis://unused",
    OPENAI_API_KEY: "unused",
    SIGN_UP: "invite",
  });

/** The configuration with the Output Checker on (#302). */
const withChecker = () =>
  loadConfig({
    API_DATABASE_URL: "postgres://unused",
    REDIS_URL: "redis://unused",
    OPENAI_API_KEY: "unused",
    SIGN_UP: "invite",
    OUTPUT_CHECKER_MODEL: "gpt-4.1-mini",
  });

/** The run settings with only the required variables set: the starting values of #18, the ones the tests prove. */
export const defaultSettings = (): RunSettings => defaults().run;

/**
 * How often the worker sends a heartbeat at most, as the run worker sets it: a cancellation reaches an activity only
 * in the answer to one, and Temporal's default makes it take some 22 seconds.
 */
export const heartbeatThrottleMs = (): number => defaults().maxHeartbeatThrottleMs;

/**
 * Temporal's development server for a test file: the SDK's local environment, the same server binary as
 * `temporal server start-dev` (skill `testes`, "Workflow").
 */
export function startTemporal(): Promise<TestWorkflowEnvironment> {
  // #1139: the binary `bun run temporal:prepare` keeps, so no test spends its download.
  return TestWorkflowEnvironment.createLocal({ server: { executable: temporalExecutable() } });
}

/**
 * A run worker on the test server, with this worker's Postgres and Redis and a faked agent runtime. #302: with
 * `outputChecker`, the Output Checker is on, as with OUTPUT_CHECKER_MODEL set, and its time limit the default's.
 */
export async function runWorkerFor(
  env: TestWorkflowEnvironment,
  agentRuntime: AgentRuntime,
  options: {
    settings?: Partial<RunSettings>;
    deps?: ReturnType<typeof makeTestDeps>;
    identity?: string;
    outputChecker?: OutputChecker;
  } = {},
): Promise<Worker> {
  const deps = options.deps ?? makeTestDeps();
  const checker = options.outputChecker;
  return createRunWorker({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    deps: { ...deps, agentRuntime, ...(checker && { outputChecker: checker }) },
    settings: {
      ...defaults().run,
      ...(checker && { outputCheck: withChecker().run.outputCheck }),
      ...options.settings,
    },
    maxHeartbeatThrottleMs: defaults().maxHeartbeatThrottleMs,
    shutdownGraceMs: 0,
    workflows: await testWorkflows(),
    ...(options.identity === undefined ? {} : { identity: options.identity }),
  });
}

/**
 * Resolves once the Room's schedule started the run's workflow (ADR-0066): from then on, the run's own is there to
 * wait on. The schedule ends only after its runs, so it is not what a test waits on to act on a run.
 */
export async function untilStarted(env: TestWorkflowEnvironment, runId: string): Promise<void> {
  const handle = env.client.workflow.getHandle(runWorkflowId(runId));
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
}

const unscripted = (name: string) => async (): Promise<never> => {
  throw new Error(`${name}: unscripted call of a fake activity`);
};

/**
 * #386: the activities of a run's approval, for the fake activities of a test about something else: none of its runs
 * asks for one, and a call fails loudly; #387, nor is stopped. A run started now generates by `generateReplyV2`, which
 * the fake answers with its own `generateReply`.
 */
export const noApprovals = (
  activities: () => Pick<RunActivities, "generateReply">,
): Pick<
  RunActivities,
  | "generateReplyV2"
  | "generateReplyV3"
  | "requestApproval"
  | "resumeAfterDecision"
  | "executeAction"
  | "interruptAction"
  | "endStoppedRun"
> => ({
  generateReplyV2: (request, options) => activities().generateReply(request, options),
  generateReplyV3: (request, options) => activities().generateReply(request, options),
  requestApproval: unscripted("requestApproval"),
  resumeAfterDecision: unscripted("resumeAfterDecision"),
  executeAction: unscripted("executeAction"),
  interruptAction: unscripted("interruptAction"),
  endStoppedRun: unscripted("endStoppedRun"),
});

/** A payload of the history: its data is the encoded value, so a plain search of the history does not find the text. */
const isPayload = (node: object): node is Payload => "data" in node && "metadata" in node;

/**
 * Every payload of a Temporal history, decoded: what it keeps of each input and result. A search of the history as it
 * comes finds no text of them, since their data is encoded (#709 review).
 */
export function decodedPayloads(history: unknown): unknown[] {
  if (history === null || typeof history !== "object") return [];
  if (isPayload(history)) return [defaultPayloadConverter.fromPayload(history)];
  return Object.values(history).flatMap(decodedPayloads);
}
