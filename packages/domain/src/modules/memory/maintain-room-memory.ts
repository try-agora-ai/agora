import type { Deps } from "../../deps.ts";
import { err, ok } from "../../platform/result.ts";
import type { AgentRuntime, AgentUsage } from "../../ports/agent-runtime.ts";
import { findPeopleNamesEverInWorkspace, holdWorkspaceRoomMemory, readWorkspaceRoomMemory } from "../identity/index.ts";
import { canAdmitRoomMemory } from "../policy/index.ts";
import {
  announceRoomEvent,
  findEventBySeq,
  findPermissionsVersion,
  findRoomMemoryFacts,
  listActiveMemberIds,
  listEvents,
  lockRoom,
  type RoomEvent,
} from "../rooms/index.ts";
import type { MemorySystemActor } from "./admit-room-memory.ts";
import { advanceMaintenance, readMaintenance } from "./maintenance.repo.ts";
import { HYGIENE_INTERVAL_MS, inspectMaintenanceHygiene } from "./maintenance-hygiene.ts";
import {
  askMaintenanceModel,
  EXTRACT_PROMPT,
  MEASUREMENT_CONFIGURATION,
  maintenanceFailureCategory,
  modelFailureOf,
  parseCandidates,
  parseVerification,
  sourceValidity,
  VERIFY_PROMPT,
} from "./maintenance-model.ts";
import { applyMaintenanceOperations, type OperationReport, type VerifiedCandidate } from "./maintenance-operations.ts";
import { maintenanceUsage } from "./maintenance-usage.ts";
import { findItem, listExcludedEvidence, listPanelItems } from "./memory.repo.ts";
import { propagateRoomMemory } from "./propagate-memory.ts";

type MaintenanceDeps = Pick<Deps, "db" | "redis" | "clock" | "logger" | "billing"> & {
  agentRuntime: AgentRuntime;
  memoryMaintenanceModel?: string;
};
/** #987 owns scheduling and snapshot publication; this cursor records only the durable memory half. */
export async function maintainRoomMemory(
  deps: MaintenanceDeps,
  actor: MemorySystemActor,
  input: {
    throughSeq: number;
    signal?: AbortSignal;
    /** #1338: the Temporal attempt of the step, the key of its calls' usage events. */
    attempt?: string | undefined;
  },
) {
  const { roomId } = actor;
  if (!Number.isSafeInteger(input.throughSeq) || input.throughSeq < 1) return err({ code: "invalid_range" } as const);
  const facts = await findRoomMemoryFacts(deps.db, actor, roomId);
  if (facts?.kind !== "room") return err({ code: "room_not_found" } as const);
  const workspaceEnabled = await readWorkspaceRoomMemory(deps.db, actor);
  if (
    !canAdmitRoomMemory(actor, {
      ...facts,
      workspaceId: actor.workspaceId,
      roomId,
      memoryEnabled: facts.memoryEnabled && workspaceEnabled,
    })
  )
    return err({ code: facts.archived ? "room_archived" : "memory_off" } as const);
  if (input.throughSeq > facts.lastSeq) return err({ code: "invalid_range" } as const);
  const state = await readMaintenance(deps.db, actor, roomId);
  const cursor = state?.processedThroughSeq ?? 0;
  const pendingSources = state?.pendingSources ?? [];
  const pendingSeqs = pendingSources.flatMap((source) => source.seqs);
  if (input.throughSeq < cursor) {
    await propagateRoomMemory(deps, actor);
    return ok({ admitted: 0, replayed: true, processedThroughSeq: cursor });
  }
  if (
    input.throughSeq === cursor &&
    pendingSources.length === 0 &&
    state &&
    deps.clock.now().getTime() - state.hygieneAt.getTime() < HYGIENE_INTERVAL_MS
  ) {
    await propagateRoomMemory(deps, actor);
    return ok({ admitted: 0, replayed: true, processedThroughSeq: cursor });
  }
  const permissions = await findPermissionsVersion(deps.db, actor, roomId);
  const existing = await listPanelItems(deps.db, actor, roomId);
  const delta = await listEvents(deps.db, actor, { roomId, after: cursor, before: input.throughSeq + 1, limit: 501 });
  const lagMs = delta.length === 0 ? 0 : Math.max(0, deps.clock.now().getTime() - (delta[0]?.createdAt.getTime() ?? 0));
  if (delta.length > 500) return err({ code: "batch_too_large" } as const);
  // ADR-0116: retain literal context across a batch boundary; overlap alone is never fresh evidence.
  const overlap = cursor === 0 ? [] : await listEvents(deps.db, actor, { roomId, before: cursor + 1, limit: 20 });
  const sources = new Map(
    [...overlap, ...delta].filter((event) => event.type === "message.posted").map((event) => [event.seq, event]),
  );
  for (const seq of pendingSeqs) {
    if (seq > input.throughSeq) continue;
    const source = await findEventBySeq(deps.db, actor, roomId, seq);
    if (source?.type === "message.posted") sources.set(seq, source);
  }
  for (const event of delta) {
    if (event.type !== "memory.contested") continue;
    const item = await findItem(deps.db, actor, roomId, event.payload.memoryId);
    if (!item || item.erased) continue;
    for (const seq of item.sourceSeqs) {
      const source = await findEventBySeq(deps.db, actor, roomId, seq);
      if (source?.type === "message.posted") sources.set(seq, source);
    }
  }
  const messages = [...sources.values()]
    .filter((event) => event.type === "message.posted")
    .map((event) => ({ seq: event.seq, author: event.author, createdAt: event.createdAt, text: event.payload.text }));
  const memberIds = await listActiveMemberIds(deps.db, actor, roomId);
  const names = await findPeopleNamesEverInWorkspace(deps.db, actor, [
    ...new Set([
      ...memberIds,
      ...messages.flatMap((source) => (source.author.type === "user" ? [source.author.id] : [])),
    ]),
  ]);
  const members = memberIds.map((id) => ({ id, name: names.get(id) }));
  const today = deps.clock.now().toISOString().slice(0, 10);
  const model = deps.memoryMaintenanceModel ?? MEASUREMENT_CONFIGURATION.model;
  for (const message of messages)
    Object.assign(message, { authorName: message.author.type === "user" ? names.get(message.author.id) : undefined });
  const exclusions = await listExcludedEvidence(deps.db, actor, roomId);
  const related = existing.map(
    ({ id, kind, status, statement, sourceSeqs, validFrom, validTo, assigneeUserId, dueAt, conflictWithId }) => ({
      id,
      kind,
      status,
      statement,
      sourceSeqs,
      validFrom,
      validTo,
      assigneeUserId,
      dueAt,
      conflictWithId,
    }),
  );
  let candidates: ReturnType<typeof parseCandidates>;
  const verified: VerifiedCandidate[] = [];
  const usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const billed = maintenanceUsage(deps, actor, input.attempt);
  const measure = (input: number, output: number, cost: number, call: AgentUsage, callModel: string) => {
    usage.inputTokens += input;
    usage.outputTokens += output;
    usage.costUsd += cost;
    billed.add(callModel, call);
  };
  const signal = input.signal ?? AbortSignal.timeout(120_000);
  // #1338: out of credits, the step stops before its next call; the cursor stays, and the batch is taken again later.
  const outOfCredits = async () => {
    deps.logger.info("memory maintenance", { outcome: "paused", reason: "out_of_credits", ...usage });
    return err({ code: "out_of_credits" } as const);
  };
  if (!(await billed.mayCall())) return outOfCredits();
  try {
    candidates =
      messages.length === 0 ||
      (pendingSources.length === 0 &&
        (input.throughSeq <= cursor ||
          !delta.some((event) => event.type === "message.posted" || event.type === "memory.contested")))
        ? []
        : parseCandidates(
            await askMaintenanceModel(
              deps.agentRuntime,
              actor.workspaceId,
              EXTRACT_PROMPT,
              { messages, members, today, pendingSourceSeqs: pendingSeqs, existing: related },
              signal,
              measure,
              { logger: deps.logger, stage: "extractor", model },
            ),
            () =>
              deps.logger.info("memory maintenance refusal", {
                ...MEASUREMENT_CONFIGURATION,
                model,
                outcome: "refused",
                reason: "invalid_output",
                operation: "NOOP",
              }),
          );
    for (const candidate of candidates) {
      if (!(await billed.mayCall())) return outOfCredits();
      try {
        const sources = messages.filter((source) => candidate.evidence.some((span) => span.seq === source.seq));
        const verification = parseVerification(
          await askMaintenanceModel(
            deps.agentRuntime,
            actor.workspaceId,
            VERIFY_PROMPT,
            { candidate, sources, members, today, existing: related },
            signal,
            measure,
            { logger: deps.logger, stage: "verifier", model },
          ),
        );
        verification.validFrom = sourceValidity(candidate, verification, sources);
        deps.logger.info("memory quality", {
          ...MEASUREMENT_CONFIGURATION,
          model,
          source: "verification",
          verdict: verification.verdict,
        });
        verified.push({ candidate, verification });
      } catch (error) {
        deps.logger.info("memory maintenance refusal", {
          ...MEASUREMENT_CONFIGURATION,
          model,
          outcome: "refused",
          reason: maintenanceFailureCategory(error, signal),
          operation: "NOOP",
        });
      }
    }
  } catch (error) {
    await billed.record();
    // ADR-0014: provider/schema errors may quote Room content, so only a stable reason leaves this boundary.
    deps.logger.info("memory maintenance", {
      outcome: "retry",
      reason: "model_unavailable",
      category: maintenanceFailureCategory(error, signal),
      modelFailure: modelFailureOf(error),
      ...usage,
      coveredEvents: 0,
      pendingEvents: Math.max(0, facts.lastSeq - cursor),
      lagMs,
    });
    return err({ code: "model_unavailable" } as const);
  }
  await billed.record();
  const events: RoomEvent[] = [];
  let reports: OperationReport[] = [];
  let hygiene: Awaited<ReturnType<typeof inspectMaintenanceHygiene>>;
  const result = await deps.db.transaction(async (tx) => {
    const workspaceEnabled = await holdWorkspaceRoomMemory(tx, actor);
    if (!(await lockRoom(tx, actor, roomId))) return err({ code: "room_not_found" } as const);
    const current = await findRoomMemoryFacts(tx, actor, roomId);
    if (current?.kind !== "room") return err({ code: "room_not_found" } as const);
    if (
      !canAdmitRoomMemory(actor, {
        ...current,
        workspaceId: actor.workspaceId,
        roomId,
        memoryEnabled: current.memoryEnabled && workspaceEnabled,
      })
    )
      return err({ code: current.archived ? "room_archived" : "memory_off" } as const);
    const atCommit = await readMaintenance(tx, actor, roomId);
    if (
      (atCommit?.processedThroughSeq ?? 0) >= input.throughSeq &&
      (pendingSources.length === 0 || JSON.stringify(atCommit?.pendingSources ?? []) !== JSON.stringify(pendingSources))
    ) {
      hygiene = await inspectMaintenanceHygiene(
        tx,
        actor,
        roomId,
        atCommit?.processedThroughSeq ?? 0,
        deps.clock.now(),
      );
      return ok({ admitted: 0, replayed: true, processedThroughSeq: atCommit?.processedThroughSeq ?? 0 });
    }
    if (
      (atCommit?.processedThroughSeq ?? 0) !== cursor ||
      JSON.stringify(atCommit?.pendingSources ?? []) !== JSON.stringify(pendingSources) ||
      current.lastSeq < input.throughSeq ||
      JSON.stringify(await listPanelItems(tx, actor, roomId)) !== JSON.stringify(existing) ||
      JSON.stringify(await listExcludedEvidence(tx, actor, roomId)) !== JSON.stringify(exclusions) ||
      (await findPermissionsVersion(tx, actor, roomId)) !== permissions
    )
      return err({ code: "stale_batch" } as const);
    const applied = await applyMaintenanceOperations(
      tx,
      deps,
      actor,
      {
        cursor,
        throughSeq: input.throughSeq,
        fromSeq: Math.min(cursor + 1, ...messages.map((source) => source.seq)),
        sourceSeqs: messages.map((source) => source.seq),
        excludedSeqs: exclusions.flatMap((item) => item.sourceSeqs),
        model,
        pendingSeqs,
        pendingKey: JSON.stringify(pendingSources),
        verified,
      },
      events,
    );
    reports = applied.reports;
    const nextPending: typeof pendingSources = [];
    const deferred = applied.deferred.map((candidate) => ({
      seqs: [...new Set(candidate.evidence.map((span) => span.seq))],
    }));
    for (const pending of pendingSources) {
      if (!candidates.some((candidate) => candidate.evidence.some((span) => pending.seqs.includes(span.seq))))
        deferred.push(pending);
    }
    for (const { seqs } of deferred) {
      if (
        seqs.length === 0 ||
        !seqs.every((seq) => sources.has(seq)) ||
        seqs.every((seq) => exclusions.some((item) => item.sourceSeqs.includes(seq)))
      )
        continue;
      const previous = pendingSources.filter((pending) => pending.seqs.some((seq) => seqs.includes(seq)));
      const attempts = previous.length === 0 ? 0 : Math.max(...previous.map((pending) => pending.attempts)) + 1;
      if (attempts >= 2) {
        reports.push({ outcome: "refused", reason: "pending_exhausted", operation: "NOOP" });
      } else if (!nextPending.some((pending) => JSON.stringify(pending.seqs) === JSON.stringify(seqs)))
        nextPending.push({ seqs, attempts });
    }
    hygiene = await inspectMaintenanceHygiene(tx, actor, roomId, input.throughSeq, deps.clock.now());
    await advanceMaintenance(
      tx,
      actor,
      roomId,
      input.throughSeq,
      hygiene ? deps.clock.now() : (atCommit?.hygieneAt ?? deps.clock.now()),
      deps.clock.now(),
      nextPending,
    );
    return ok({ admitted: applied.admitted, replayed: false, processedThroughSeq: input.throughSeq });
  });
  if (result.ok)
    for (const report of reports)
      deps.logger.info(report.outcome === "refused" ? "memory maintenance refusal" : "memory maintenance operation", {
        ...report,
        ...MEASUREMENT_CONFIGURATION,
        model,
      });
  if (result.ok) await propagateRoomMemory(deps, actor);
  if (result.ok && hygiene) deps.logger.info("memory hygiene", hygiene);
  if (result.ok) for (const event of events) await announceRoomEvent(deps, { roomId, seq: event.seq });
  deps.logger.info("memory maintenance", {
    outcome: result.ok ? (result.value.replayed ? "replayed" : "processed") : "retry",
    ...(!result.ok && { reason: result.error.code }),
    ...(result.ok && { admitted: result.value.admitted }),
    ...usage,
    coveredEvents: result.ok && !result.value.replayed ? delta.length : 0,
    pendingEvents: result.ok ? Math.max(0, facts.lastSeq - input.throughSeq) : Math.max(0, facts.lastSeq - cursor),
    lagMs,
  });
  return result;
}
