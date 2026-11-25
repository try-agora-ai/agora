import {
  checkCreditBalances,
  checkSubscriptionAuth,
  closeDb,
  createConnectorsLibrarySources,
  createCoreLibraryIndex,
  createDb,
  createJsonLogger,
  createLogMailer,
  createMcpToolServer,
  createOpenAiMeetingNotesWriter,
  createOpenAiOutputChecker,
  createOpenAiTurnJudge,
  createRedis,
  createResendMailer,
  createStripeTopUpCharges,
  createTemporalCallSessions,
  createTemporalRoomCheckpointLauncher,
  createTemporalRoutineScheduler,
  createTemporalRunLauncher,
  createVaultToolTokens,
  createWebPush,
  developmentVapidKeys,
  discoverRoomCheckpoints,
  endCallsWithoutGateway,
  errorFields,
  expireDueCredits,
  failAbandonedRuns,
  generateDueCollectionDigests,
  holdOverduePlans,
  pauseFastSpenders,
  queuedMeetingGateway,
  RUN_FAILURES,
  relaunchQueuedRuns,
  reportStuckRuns,
  resendUnheardDecisions,
  sendCreditWarnings,
  syncRoutineSchedules,
  systemClock,
  takeStorageSnapshots,
  topUpLowBalances,
} from "@agora/domain";
import {
  exportLog,
  primeFailedRunCounts,
  recordCreditEntries,
  recordPlanTransition,
  recordUsageEvent,
  shutdownTelemetry,
  traceFields,
  traceHeaders,
} from "@agora/telemetry";
import { NativeConnection } from "@temporalio/worker";
import { createAgentRuntime } from "./agent-runtime.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { createRunWorker, workflowsFor } from "./worker.ts";

// How long the exit waits for the telemetry to send what is queued; an exporter that is down never holds it longer.
const TELEMETRY_SHUTDOWN_MS = 3_000;

function readConfig() {
  try {
    return loadConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // The worker does not start without valid configuration; the message names the variable.
    createJsonLogger().error("run worker refused to start", { reason: error.message });
    process.exit(1);
  }
}

const config = readConfig();
// Each line carries its trace and goes to OTLP too when the telemetry is on (`instrument.ts`), as in the API.
const logger = createJsonLogger({ level: config.logLevel, context: traceFields, forward: exportLog });
// #1072: a subscription credential the worker cannot turn into auth fails every Run on it; it refuses to start instead.
if (config.subscriptions) {
  const check = await checkSubscriptionAuth(config.subscriptions);
  if (!check.ok) {
    logger.error("run worker refused to start", { reason: check.reason });
    process.exit(1);
  }
  logger.info("subscription auth ready", { providers: check.providers });
}
const db = createDb({
  url: config.databaseUrl,
  onPoolError: (error) => logger.error("postgres pool error", errorFields(error)),
});
const redis = createRedis({
  url: config.redisUrl,
  onError: (error) => logger.warn("redis connection error", errorFields(error)),
});
// #709 (c2b), #1319: one client of the Connectors, for the run's attachments and the storage snapshot's sums.
const connectors = createConnectorsLibrarySources(config.connectors);
const deps = {
  db,
  redis,
  clock: systemClock,
  logger,
  // #1351 (ADR-0160): the credit warnings, through Resend when its key is set; otherwise only logged.
  mailer: config.resend ? createResendMailer(config.resend) : createLogMailer(logger),
  // ADR-0151: the switch of credits, for the admission of a Routine's Run and the check before each call.
  billing: {
    ...config.billingEnforcement,
    // #1338: the counter of usage events by source, for the calls to the model outside a Run.
    onUsageEvent: (source: Parameters<typeof recordUsageEvent>[0]) => recordUsageEvent(source, true),
  },
  agentRuntime: createAgentRuntime(config),
  memoryMaintenanceModel: config.memoryMaintenanceModel,
  // #250: the agent's search in the Room's Collections; #332: in the run's trace, with its id.
  libraryIndex: createCoreLibraryIndex(config.core && { ...config.core, traceHeaders }),
  // #709 (c2b): the files of the message that called the agent, read from the Connectors at the time of the run.
  messageAttachments: connectors,
  // #1319: the files and attachments a workspace keeps, for the daily storage snapshot.
  librarySources: connectors,
  // #384: the Tools' MCP servers, and the vault where their tokens are read (ADR-0063, ADR-0064).
  toolServer: createMcpToolServer({ allowedHosts: config.toolServerAllowedHosts }),
  toolTokens: createVaultToolTokens(config.credentials),
  // #302: the Output Checker in shadow, on the same provider and key as the agents' model; off without its model.
  ...(config.outputCheckerModel !== undefined && {
    outputChecker: createOpenAiOutputChecker({
      apiKey: config.openai.apiKey,
      baseUrl: config.openai.baseUrl,
      model: config.outputCheckerModel,
    }),
  }),
  // For the sweep that launches again a run whose launch by the API was lost (ADR-0034).
  runLauncher: createTemporalRunLauncher(config.temporal),
  // #1328: the judge of a line no rule of the turn decides, in a Room's chat and in a call.
  turnJudge: createOpenAiTurnJudge({ ...config.openai, model: config.turnJudgeModel }),
  // #1043, #1217, #1307: the agents in the calls inside a Room: the wait of a question to the group, and the notes.
  ...(config.calls && {
    calls: {
      questionWaitMs: config.calls.questionWaitMs,
      proactivity: config.calls.proactivity,
      notesWriter: createOpenAiMeetingNotesWriter({ ...config.openai, model: config.calls.notesModel }),
    },
  }),
  // ADR-0123: a Routine's firing asks its run as a person's message does, within the same caps, and a Routine that
  // fails in a row pauses its own schedule.
  routineScheduler: createTemporalRoutineScheduler(config.temporal),
  agentRequestCaps: config.agentRequestCaps,
  // Only Metis in a personal conversation reads the providers; a Routine never targets one (`canCreateRoutine`).
  modelProviders: [],
  // ADR-0124: the browser notification of an approval the run asks for.
  ...(config.vapid !== undefined && {
    webPush: createWebPush(config.vapid === "development" ? developmentVapidKeys() : config.vapid),
  }),
};

// #1078: the zeros reach the collector before the worker takes a run; a collector that is down waits 5 s at most.
await primeFailedRunCounts(RUN_FAILURES, 5_000);

const connection = await NativeConnection.connect({
  address: config.temporal.address,
  ...(config.temporal.apiKey === undefined ? {} : { tls: true, apiKey: config.temporal.apiKey }),
});
const worker = await createRunWorker({
  connection,
  namespace: config.temporal.namespace,
  deps,
  settings: config.run,
  subscriptions: config.subscriptions,
  llmGateway: config.llmGateway !== undefined,
  maxHeartbeatThrottleMs: config.maxHeartbeatThrottleMs,
  shutdownGraceMs: config.shutdownGraceMs,
  // The image carries the workflows bundled by the build next to this file; from source they are bundled now.
  workflows: workflowsFor(config.calls !== undefined, new URL("./", import.meta.url)),
});

/** Runs `sweep` every `everyMs`, one at a time: a slow sweep delays the next one instead of overlapping it. */
function every(everyMs: number, failure: string, sweep: () => Promise<void>): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const next = () => {
    timer = setTimeout(async () => {
      try {
        await sweep();
      } catch (error) {
        logger.error(failure, errorFields(error));
      }
      if (!stopped) next();
    }, everyMs);
  };
  next();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

// The alert of a run stuck in queued or working (#18, observability), as a warning line. Each sweep goes on from
// where the one before stopped, so each stuck run is reported once. #1116: a run working past the abandoned limit is
// ended failed first, so a worker that starts again, with no cursor, does not report it at every start.
let reportedUpTo: Parameters<typeof reportStuckRuns>[1]["after"];
const stopStuckCheck = every(config.stuck.checkEveryMs, "stuck run check failed", async () => {
  await failAbandonedRuns(deps, { workingForMs: config.stuck.abandonedAfterMs });
  reportedUpTo = (await reportStuckRuns(deps, { stuckAfterMs: config.stuck.afterMs, after: reportedUpTo })).after;
});
// ADR-0034: the run's row is the outbox of its launch; the API's launch is the fast path, this sweep the safe one.
const stopRelaunch = every(config.relaunch.checkEveryMs, "run relaunch failed", async () => {
  await relaunchQueuedRuns(deps, { queuedForMs: config.relaunch.afterMs });
});
// #386: the decision of an approval reaches its run from the API right after the commit; this sweep is the safe path.
const stopDecisionResend = every(config.approvalResend.checkEveryMs, "approval decision resend failed", async () => {
  await resendUnheardDecisions(deps, { decidedForMs: config.approvalResend.afterMs });
});

const checkpointLauncher = createTemporalRoomCheckpointLauncher(config.temporal);
let checkpointAfter: string | undefined;
const stopCheckpoints = every(60_000, "room checkpoint discovery failed", async () => {
  const page = await discoverRoomCheckpoints(deps, checkpointAfter);
  for (const room of page.rooms) await checkpointLauncher.launch(room);
  checkpointAfter = page.after;
});

// ADR-0123: every Routine's schedule put back as the Postgres has it, for a save the API could not make.
const stopRoutineSync = every(5 * 60_000, "routine schedule sync failed", async () => {
  await syncRoutineSchedules(deps);
});

// #1270 (ADR-0144): a call in an external meeting whose gateway is gone is ended by the system, freeing its Room. The
// queue the gateway reports to is in the Valkey this worker shares with the API; a gateway still alive later hears the
// leave there. The call's workflow is told of the end, so its notes are written.
const callSessions = createTemporalCallSessions(config.temporal);
const gatewayDeps = {
  ...deps,
  meetingGateway: queuedMeetingGateway(deps),
  calls: { ...deps.calls, sessions: callSessions },
};
const stopGatewaySweep = every(config.meetingGatewaySweep.checkEveryMs, "meeting gateway sweep failed", async () => {
  await endCallsWithoutGateway(gatewayDeps, { quietForMs: config.meetingGatewaySweep.quietForMs });
});

let digestAfter: string | undefined;
const stopDigests = every(60_000, "collection memory digest schedule failed", async () => {
  digestAfter = (await generateDueCollectionDigests(deps, digestAfter)).after;
});

// #1318 (ADR-0146): what is left of a grant past its expiry leaves the balance within the hour (a movement on the
// workspace expires it at once), and each balance is checked against the sum of its ledger once per UTC day, at the
// first sweep of the day, so a worker restarted more often than daily still checks.
let creditsCheckedOn: string | undefined;
const stopCreditSweep = every(60 * 60_000, "credit sweep failed", async () => {
  recordCreditEntries((await expireDueCredits(deps)).entries);
  // ADR-0152: a plan past due for longer than its grace is held.
  const held = await holdOverduePlans(deps, { graceMs: config.billingGraceMs });
  for (const change of held.statusChanges) recordPlanTransition("system", change.to);
  const today = deps.clock.now().toISOString().slice(0, 10);
  if (creditsCheckedOn === today) return;
  await checkCreditBalances(deps);
  creditsCheckedOn = today;
});

// ADR-0161: the automatic top-ups, each minute: a workspace below its Owner's threshold is charged a pack on its saved
// card, once at a time and within its monthly limit. Without Stripe's key it does not run.
const topUpCharges = config.stripeSecretKey && createStripeTopUpCharges({ secretKey: config.stripeSecretKey });
const stopTopUpSweep = topUpCharges
  ? every(60_000, "automatic top-up sweep failed", async () => {
      const swept = await topUpLowBalances({ ...deps, payments: topUpCharges });
      for (const entries of swept.entries) recordCreditEntries(entries);
    })
  : undefined;
// #1351 (ADR-0160): each share of the cycle's pool a workspace reached is warned of within the minute. The window is
// longer than the period, so a sweep that failed or a worker restarted still reads a balance that moved meanwhile; a
// share already warned of is not warned of again.
const stopCreditWarnings = every(60_000, "credit warning sweep failed", async () => {
  await sendCreditWarnings(deps, { movedWithinMs: 60 * 60_000 });
});

// #1370 (ADR-0165): a workspace that spent its share of the pool within the hour has its Routines paused, once, and
// its Owners emailed, within the minute.
const stopSpendVelocity = every(60_000, "spend velocity sweep failed", async () => {
  await pauseFastSpenders(deps, { poolPercent: config.billingVelocityPoolPercent });
});

// #1319 (ADR-0147): the daily storage snapshot of each workspace, asked of the Connectors and the Core. A workspace
// whose services did not answer keeps the snapshot before and is tried again at the next sweep of the day.
let storageAfter: string | undefined;
const stopStorageSnapshots = every(10 * 60_000, "storage snapshot sweep failed", async () => {
  storageAfter = (await takeStorageSnapshots(deps, storageAfter)).after;
});

logger.info("run worker started", { namespace: config.temporal.namespace });
try {
  // The SDK stops the worker on SIGTERM and SIGINT: run() resolves once activities in flight were handed back.
  await worker.run();
  logger.info("run worker stopped");
} finally {
  stopCreditSweep();
  stopTopUpSweep?.();
  stopCreditWarnings();
  stopSpendVelocity();
  stopStorageSnapshots();
  stopDigests();
  stopGatewaySweep();
  stopRoutineSync();
  stopCheckpoints();
  await checkpointLauncher.close();
  stopStuckCheck();
  stopRelaunch();
  stopDecisionResend();
  await connection.close();
  await Promise.allSettled([
    callSessions.close(),
    deps.runLauncher.close(),
    deps.routineScheduler.close(),
    closeDb(db),
    redis.close(),
  ]);
  await shutdownTelemetry(TELEMETRY_SHUTDOWN_MS);
}
// #22: an export still waiting on a collector that does not answer would hold the process for the exporter's own
// timeout (10 s), past the telemetry's deadline. A failure above never gets here: it ends the process with code 1.
process.exit(0);
