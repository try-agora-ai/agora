import { createHash } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { AgentRuntime, AgentTranscript, AgentUsage, BillingPath } from "../../ports/agent-runtime.ts";
import { creditsOf, runCreditsOf } from "../billing/index.ts";
import { matchesMemorySource, type RecalledMemory } from "../memory/index.ts";
import { findEventBySeq, listGateEntries, type RunLimit } from "../rooms/index.ts";
import { markedSources, type RetrievedSource } from "./citations.ts";
import { modelSteps } from "./model-steps.ts";
import { readRunMemory } from "./read-run-memory.ts";
import { type RunAccessLost, runMayAnswer } from "./run-access.ts";
import {
  afterModelCall,
  afterWork,
  passedLimit,
  type RunLimits,
  type RunSpent,
  reachedLimit,
  toMicroUsd,
} from "./run-budget.ts";
import { buildRunContext } from "./run-context.ts";
import { runCreditGuard } from "./run-credits.ts";
import { contextBudget, DYNAMIC_BAND_TOKENS, systemPromptOf, tokensOf } from "./run-prompt.ts";
import { takeRunSteering } from "./run-steering.ts";
import { attemptUsageRecorder, type RunUsageEvents } from "./run-usage-events.ts";
import { findRun, findRunWelcome, recordRunSpent } from "./runs.repo.ts";
import {
  declaredDefinitionTokens,
  type PendingAction,
  type RunToolsInput,
  type RunWait,
  runTools,
  type SearchTopK,
  type ToolGatewayDeps,
  topKFor,
} from "./tool-gateway.ts";

/**
 * The model's turn: the agent's final text, or the limit it stopped at, with nothing to post (#20); or that `signal`
 * stopped it, with the text it had written and no usage (#37). #250: a finished reply comes with the chunks its
 * searches gave it that the text marks, each under its ref, for the post to cite; none marked, no `sources`, as before.
 */
type GeneratedRunReply =
  | { kind: "finished"; text: string; usage: AgentUsage; spent: RunSpent; sources?: RetrievedSource[] }
  | { kind: "limit_reached"; limit: RunLimit; spent: RunSpent }
  | { kind: "aborted"; text: string; spent: RunSpent }
  /** #305: the Room's permissions changed before a call to a tool; the reply is generated again, nothing posted. */
  | { kind: "permissions_changed"; spent: RunSpent }
  /**
   * #386: the model asked for a write: the reply paused on it, and goes on from `transcript` once the Room decides it.
   * `sources`, what the searches gave it so far, which the reply that goes on may still cite.
   */
  | {
      kind: "approval_needed";
      transcript: AgentTranscript;
      action: PendingAction;
      sources: RetrievedSource[];
      usage: AgentUsage;
      spent: RunSpent;
    };

/**
 * #386: a reply that paused on a write goes on: from its `transcript`, with `result` as what the write gave back, and
 * `sources` what its searches had given it. `permissionsVersion`, the one the paused generation began with.
 */
export type ResumedReply = {
  transcript: AgentTranscript;
  result: string;
  sources: RetrievedSource[];
  permissionsVersion: number;
  /**
   * #1113 (ADR-0136): the write was declined with a reason, so the reply must adapt to it (`AgentRuntimeInput`);
   * `arguments`, those of the declined request.
   */
  adapt?: { arguments: Record<string, unknown>; reason?: string | undefined } | undefined;
};

/**
 * The agent's reply for a run (#18): its context sent to the model through the agent runtime. It posts nothing:
 * a retry generates again, and whoever posts the reply does it once (#19); it only writes what the run spent (#22). `signal` stops the call. The model is not
 * called when the person who asked can no longer read the Room or the agent left it (orchestrator's decision on #19).
 *
 * #20: before each call to the model, what the run spent (`spent`, from the attempts before this one) is compared
 * with its limits; one reached, the reply stops there. A reply whose last call passed a limit is not posted either
 * (ADR-0036). `onSpent` hears every change of it, so the caller keeps it durable: a failed attempt, or one whose
 * worker died, still counts.
 *
 * #22: what the run spent is written to it as the attempt ends, however it ends: the Owner's Runs read it there.
 * #37: with it, the calls whose usage never arrived: `unknownUsageCalls` of the attempts before, and this one's if
 * `signal` aborted it.
 *
 * #1321 (ADR-0148): with `usageEvents`, each call to the model also records its usage event, and the call `signal`
 * aborted one with unknown usage; every write is done before the attempt's spending is.
 */
export async function generateRunReply(
  deps: Pick<Deps, "db" | "logger" | "clock" | "libraryIndex" | "redis" | "messageAttachments" | "billing"> & {
    agentRuntime: AgentRuntime;
  } & ToolGatewayDeps,
  auth: AuthContext,
  input: GenerateInput,
): Promise<Result<GeneratedRunReply, { code: "run_not_found" } | RunAccessLost>> {
  let spent = input.spent;
  // This attempt's tokens; the ones read from or written to the cache count as input, as the telemetry counts them.
  const tokens = { inputTokens: 0, outputTokens: 0 };
  // #1313: the path the attempt's calls took, as the runtime reports it.
  let billingPath: BillingPath | undefined;
  let unknownUsageCalls = input.unknownUsageCalls;
  const recorder: { current?: ReturnType<typeof attemptUsageRecorder> | undefined } = {};
  try {
    const generated = await generate(deps, auth, {
      ...input,
      recorder,
      onSpent: (next) => {
        spent = next;
        input.onSpent(next);
      },
      onUsage: (usage) => {
        tokens.inputTokens += usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
        tokens.outputTokens += usage.outputTokens;
        billingPath = usage.billingPath ?? billingPath;
      },
    });
    if (generated.ok && generated.value.kind === "aborted") unknownUsageCalls += 1;
    return generated;
  } finally {
    try {
      await recorder.current?.settled();
    } finally {
      await recordRunSpent(deps.db, auth, { runId: input.runId, spent, ...tokens, unknownUsageCalls, billingPath });
    }
  }
}

type GenerateInput = {
  runId: string;
  /** #1028: C's limit and the total text ceiling, independent of catalog window growth. */
  contextTokens: number;
  mostContextTokens?: number | undefined;
  /** #984: the most tokens each call to the model may write; without it, the model's own limit. */
  maxOutputTokens?: number | undefined;
  /** #319: how many chunks a search of the run asks for, by the run's model. */
  searchTopK: SearchTopK;
  /** #385: the wait for another run, by the run worker's configuration. */
  runWait: RunWait;
  signal: AbortSignal;
  limits: RunLimits;
  spent: RunSpent;
  /** The calls of the attempts before this one whose usage never arrived (#37), as the heartbeat carries them. */
  unknownUsageCalls: number;
  onSpent: (spent: RunSpent) => void;
  onProgress: () => void;
  /**
   * #386: the reply pauses on a write (`approval_needed`) instead of telling the model it needs an approval. A workflow
   * from before #386 cannot wait for one, and asks without it.
   */
  pauseOnWrites?: boolean | undefined;
  /** #386: the paused reply this generation goes on from. */
  resume?: ResumedReply | undefined;
  /** #1321: records a usage event per call to the model; the run worker always passes it. */
  usageEvents?: RunUsageEvents | undefined;
};

async function generate(
  deps: Pick<Deps, "db" | "logger" | "clock" | "libraryIndex" | "redis" | "messageAttachments" | "billing"> & {
    agentRuntime: AgentRuntime;
  } & ToolGatewayDeps,
  auth: AuthContext,
  input: GenerateInput & {
    onUsage: (usage: AgentUsage) => void;
    recorder: { current?: ReturnType<typeof attemptUsageRecorder> | undefined };
  },
): Promise<Result<GeneratedRunReply, { code: "run_not_found" } | RunAccessLost>> {
  // Active time is this attempt's from its start, as the activity's heartbeat counts it, added to what the attempts
  // before spent: the waits between them do not count.
  const startedAt = deps.clock.now().getTime();
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  const allowed = await runMayAnswer(deps, auth, run);
  if (!allowed.ok) return allowed;
  // ADR-0151: what the Run may still spend in credits, when running out stops it; the run worker always records usage.
  const credits = input.usageEvents && runCreditGuard(await runCreditsOf(deps, auth, { runId: input.runId }));
  const outOfCredits = (): RunLimit | null => (credits?.exhausted() ? "credit_limit" : null);
  const already = reachedLimit(input.spent, input.limits) ?? outOfCredits();
  if (already) return ok(stopped(deps, input.runId, already, input.spent));
  let memorySources: RecalledMemory[] = [];
  const onMemorySources = (items: RecalledMemory[]) => {
    memorySources = items;
  };
  let context = await buildRunContext(deps, auth, {
    onMemorySources,
    ...input,
    readsImages: (model) => deps.agentRuntime.readsImages(model),
    contextWindow: (model) => deps.agentRuntime.contextWindow(model),
  });
  if (!context.ok) return context;

  let spent = input.spent;
  /** ADR-0036, ADR-0151: the limit the Run is at before its next call: the Run's own, then the workspace's credits. */
  const limitNow = () => reachedLimit(spent, input.limits) ?? outOfCredits();
  const record = (next: RunSpent) => {
    spent = afterWork({ ...next, activeMs: input.spent.activeMs }, deps.clock.now().getTime() - startedAt);
    input.onSpent(spent);
  };
  // #386: a transcript of another version of the Room's permissions is not gone on from: it may hold what the Room no
  // longer allows. The generation starts over from the Room, as a redo does (ADR-0056).
  let resume =
    input.resume !== undefined && input.resume.permissionsVersion !== run.permissionsVersion ? undefined : input.resume;
  if (resume?.sources?.some((source) => source.sourceKind === "room_memory")) {
    const currentMemory = await readRunMemory(deps, auth, run, { includeHistory: true });
    if (
      resume.sources.some(
        (source) =>
          source.sourceKind === "room_memory" && !currentMemory.items.some((item) => matchesMemorySource(source, item)),
      )
    )
      resume = undefined;
  }
  if (input.resume !== undefined && resume === undefined) {
    deps.logger.info("run resumed from the start after origins changed", {
      runId: toPublicId("run", input.runId),
      roomId: toPublicId("room", run.roomId),
      pausedPermissionsVersion: input.resume.permissionsVersion,
      runPermissionsVersion: run.permissionsVersion,
    });
  }
  // #250: what the searches of this attempt gave the model, by ref; a retry searches again, with refs of its own.
  // #386: a reply that goes on keeps what the searches before its pause gave it, under the same refs.
  const received: RetrievedSource[] = [...(resume?.sources ?? [])];
  // #386: the write the reply paused on.
  let pending: PendingAction | undefined;
  // #305: set by the Tool Gateway when the Room's permissions are no longer the version this generation began with.
  let permissionsChangedTo: number | null = null;
  const toolInput: RunToolsInput = {
    runId: input.runId,
    roomId: run.roomId,
    agentId: run.agentId,
    agentVersionId: run.agentVersionId,
    topK: topKFor(input.searchTopK, context.value.model),
    received,
    permissionsVersion: run.permissionsVersion,
    runWait: input.runWait,
    onProgress: input.onProgress,
    // #986: the history's tools reach what the context left out.
    historyCut: context.value.contextCut,
    // #1404 (ADR-0167): what the reply loaded before its pause counts in the run's limit when it goes on.
    loadedBefore: resume?.transcript.loaded ?? [],
    byRoutine: await isRoutineRequest(deps, auth, run),
    onPermissionsChanged: (current) => {
      permissionsChangedTo = current;
    },
    ...(input.pauseOnWrites === true && {
      onApprovalNeeded: (action: PendingAction) => {
        pending = action;
      },
    }),
    // ADR-0036: a call to a tool is a step, counted before it runs; at a limit it does not run.
    step: () => {
      if (limitNow() !== null) return false;
      record({ ...spent, steps: spent.steps + 1 });
      return true;
    },
  };
  // #1411 (ADR-0171): a welcome, set off by someone entering the Room, acts on nothing: no tool, no reaction.
  const welcome = (await findRunWelcome(deps.db, auth, run.retryOf ?? run.id)) !== undefined;
  const offered = async (input: RunToolsInput): Promise<Awaited<ReturnType<typeof runTools>>> =>
    welcome ? { tools: [], instructions: null } : runTools(deps, auth, input);
  let { tools, instructions } = await offered(toolInput);
  // #1404 (ADR-0167): a deferred tool takes room in the context only once declared: loaded before the pause, or later.
  const definitionTokens = () => declaredDefinitionTokens(tools, resume?.transcript.loaded ?? []);
  const reservedTokens = () =>
    definitionTokens() + tokensOf(["", ...(instructions === null ? [] : [instructions]), SOCIAL_CLOSURE].join("\n\n"));
  // #1028: tools count in A too. Only reread C when they consume the total's remaining space; a newly cut
  // conversation gains the history tools, whose definitions can require one more reduction.
  let accountedReserved = 0;
  for (let pass = 0; pass < 2; pass += 1) {
    const bands = context.value.contextBandTokens;
    const extra = reservedTokens();
    const remaining = contextBudget(
      deps.agentRuntime.contextWindow(context.value.model),
      input,
      bands.fixed - accountedReserved + bands.snapshot + Math.max(DYNAMIC_BAND_TOKENS, bands.dynamic) + extra,
    );
    if (bands.conversation <= remaining) break;
    const wasCut = context.value.contextCut;
    accountedReserved = extra;
    context = await buildRunContext(deps, auth, {
      onMemorySources,
      ...input,
      readsImages: (model) => deps.agentRuntime.readsImages(model),
      contextWindow: (model) => deps.agentRuntime.contextWindow(model),
      reservedTokens: extra,
    });
    if (!context.ok) return context;
    if (wasCut || !context.value.contextCut) break;
    ({ tools, instructions } = await offered({ ...toolInput, historyCut: true }));
  }
  // #984: the tools' instructions and the social closure are fixed too: before the Room's memory and what changes.
  const { prompt, ...sent } = context.value;
  for (const source of memorySources) if (!received.some((item) => item.ref === source.ref)) received.push(source);
  const systemPrompt = systemPromptOf({
    ...prompt,
    fixed: [...prompt.fixed, ...(instructions === null ? [] : [instructions]), ...(welcome ? [] : [SOCIAL_CLOSURE])],
  });
  // #522: what the generation does shows on its agent's line; a generation after the gate refused one writes again.
  // The gate writes nothing else before a generation: its release, or its hold, ends the run.
  const redone = (await listGateEntries(deps.db, auth, input.runId)).length > 0;
  // #1121, ADR-0014: the size of what the agent wrote and the Room will not get, never the text.
  const unposted = (characters: number) => {
    if (characters === 0) return;
    deps.logger.warn("run step text not posted", {
      runId: toPublicId("run", input.runId),
      roomId: toPublicId("room", run.roomId),
      agentId: toPublicId("agent", run.agentId),
      characters,
    });
  };
  const steps = modelSteps(deps, { roomId: run.roomId, agentId: run.agentId, runId: input.runId }, redone);
  const fixedTokens = tokensOf(systemPrompt) + definitionTokens();
  // #1321: what the first call sends, as the context's bands estimate it; the calls after it send at least as much.
  const bands = sent.contextBandTokens;
  const recorder =
    input.usageEvents &&
    attemptUsageRecorder(
      deps,
      auth,
      {
        runId: input.runId,
        agentId: run.agentId,
        roomId: run.roomId,
        requestedBy: run.requestedBy,
        model: context.value.model,
      },
      { ...input.usageEvents, onDebited: (available) => credits?.landed(available) },
      fixedTokens + bands.snapshot + bands.conversation + bands.dynamic,
    );
  input.recorder.current = recorder;
  let reply: Awaited<ReturnType<AgentRuntime["reply"]>>;
  try {
    reply = await deps.agentRuntime.reply({
      ...sent,
      workspaceId: auth.workspaceId,
      systemPrompt,
      sessionId: sessionIdOf(auth.workspaceId, run.agentVersionId),
      contextBandTokens: { ...sent.contextBandTokens, fixed: fixedTokens },
      ...(input.maxOutputTokens !== undefined && { maxOutputTokens: input.maxOutputTokens }),
      signal: input.signal,
      onProgress: () => {
        steps.onProgress();
        input.onProgress();
      },
      onModelTiming: (event) => {
        // #1321: a request in flight is the call a dead worker or an abort leaves without usage.
        if (event === "request") recorder?.request();
        return steps.onModelTiming(event);
      },
      tools,
      ...(resume !== undefined && {
        resume: {
          transcript: resume.transcript,
          result: resume.result,
          ...(resume.adapt !== undefined && { adapt: resume.adapt }),
        },
      }),
      afterModelCall: (usage) => {
        // #1321: a call heard after the abort is the one cut short: the provider reports zero for it (ADR-0037).
        if (input.signal.aborted) recorder?.aborted();
        else recorder?.known(usage);
        // ADR-0151: the call's credits, counted at once; the subscription's calls cost none.
        if (usage.billingPath !== "subscription" && input.usageEvents)
          credits?.spend(creditsOf(toMicroUsd(usage.costUsd), input.usageEvents.multiplier));
        input.onUsage(usage);
        record(afterModelCall(spent, usage));
        return limitNow() === null;
      },
      // ADR-0122: a steer is read only while the run may make the call it adds; one left unread goes with the run's end.
      takeSteering: async () => {
        if (permissionsChangedTo !== null || pending !== undefined || limitNow() !== null) return [];
        return takeRunSteering(deps, auth, { runId: input.runId });
      },
      onUnpostedText: unposted,
      // ADR-0036: the time the tools took counts before the next call; the last record is from before they ran.
      mayCallModelAgain: () => {
        record(spent);
        return permissionsChangedTo === null && limitNow() === null;
      },
    });
  } finally {
    record(spent);
    await steps.end();
  }
  // #37: stopped from outside, whether it passed a limit or not; the caller knows why.
  if (reply.kind === "aborted") {
    recorder?.aborted();
    return ok({ kind: "aborted", text: reply.text, spent });
  }
  if (permissionsChangedTo !== null) {
    // ADR-0014: ids and versions. The source of the gate's redone decisions taken before a tool.
    deps.logger.info("run redone after permissions changed", {
      runId: toPublicId("run", input.runId),
      roomId: toPublicId("room", run.roomId),
      agentId: toPublicId("agent", run.agentId),
      runPermissionsVersion: run.permissionsVersion,
      roomPermissionsVersion: permissionsChangedTo,
      at: "tool",
    });
    return ok({ kind: "permissions_changed", spent });
  }
  if (reply.kind === "paused") {
    if (pending === undefined) throw new Error("The agent runtime paused a reply on no write");
    // ADR-0014: ids and the operation's name, configuration of the workspace; never an argument.
    deps.logger.info("run paused for an approval", {
      runId: toPublicId("run", input.runId),
      toolId: toPublicId("tool", pending.toolId),
      operation: pending.operation,
      steps: spent.steps,
    });
    return ok({
      kind: "approval_needed",
      transcript: reply.transcript,
      action: pending,
      sources: received,
      usage: reply.usage,
      spent,
    });
  }
  if (reply.kind === "stopped") {
    const limit = limitNow();
    if (limit === null) throw new Error("The agent runtime stopped a reply below every limit");
    return ok(stopped(deps, input.runId, limit, spent));
  }
  // ADR-0151: a reply whose last call left the workspace below zero is not posted, as one past the Run's own limits.
  const passed = passedLimit(spent, input.limits) ?? (credits?.overdrawn() ? "credit_limit" : null);
  if (passed) {
    unposted(reply.text.length);
    return ok(stopped(deps, input.runId, passed, spent));
  }
  // ADR-0014: ids, model and usage; never the context nor the reply.
  deps.logger.info("run reply generated", {
    runId: toPublicId("run", input.runId),
    model: context.value.model,
    messages: context.value.messages.length,
    steps: spent.steps,
    activeMs: spent.activeMs,
    ...reply.usage,
  });
  const sources = markedSources(reply.text, received);
  return ok({ kind: "finished", text: reply.text, usage: reply.usage, spent, ...(sources.length > 0 && { sources }) });
}

/** #1028: isolated routing per workspace and immutable agent version; ids only, within OpenAI's 64 characters. */
const sessionIdOf = (workspaceId: string, agentVersionId: string): string =>
  createHash("sha256").update(`${workspaceId}:${agentVersionId}`).digest("base64url");

/** The run reached `limit`: logged with what it spent, the source of the counter of runs by limit (#20). */
function stopped(
  deps: Pick<Deps, "logger">,
  runId: string,
  limit: RunLimit,
  spent: RunSpent,
): GeneratedRunReply & { kind: "limit_reached" } {
  deps.logger.info("run reached a limit", { runId: toPublicId("run", runId), limit, ...spent });
  return { kind: "limit_reached", limit, spent };
}

/** #876: an emoji-only final answer is an intent to react to this run's triggering message. */
const SOCIAL_CLOSURE =
  "For social closure only (thanks, greetings, congratulations or goodbye), you may replace your entire reply with exactly one of 👍 🙏 🎉 👋. It becomes a reaction to the message that requested this run, not a message. Do not use this for a task, a substantive question, or anything needing an answer. Never use a reaction after your own question or while an approval is pending. Otherwise answer normally. Reactions never call another agent.";

/** #1404 (ADR-0123): whether a Routine sent the request the run answers, so nobody in the conversation asked for it. */
async function isRoutineRequest(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  run: { roomId: string; triggerSeq: number },
): Promise<boolean> {
  const trigger = await findEventBySeq(deps.db, auth, run.roomId, run.triggerSeq);
  return trigger?.type === "message.posted" && trigger.payload.routine !== undefined;
}
