import type { Deps } from "../../deps.ts";
import { err, ok } from "../../platform/result.ts";
import type { AgentRuntime } from "../../ports/agent-runtime.ts";
import { holdWorkspaceRoomMemory, readWorkspaceRoomMemory } from "../identity/index.ts";
import { canAdmitRoomMemory } from "../policy/index.ts";
import {
  announceRoomEvent,
  findEventBySeq,
  findPermissionsVersion,
  findRoomMemoryFacts,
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
  parseCandidates,
  parseVerification,
  VERIFY_PROMPT,
} from "./maintenance-model.ts";
import { applyMaintenanceOperations, type OperationReport, type VerifiedCandidate } from "./maintenance-operations.ts";
import { findItem, listExcludedEvidence, listPanelItems } from "./memory.repo.ts";
import { propagateRoomMemory } from "./propagate-memory.ts";

type MaintenanceDeps = Pick<Deps, "db" | "redis" | "clock" | "logger"> & { agentRuntime: AgentRuntime };
/** #987 owns scheduling and snapshot publication; this cursor records only the durable memory half. */
export async function maintainRoomMemory(
  deps: MaintenanceDeps,
  actor: MemorySystemActor,
  input: { throughSeq: number; signal?: AbortSignal },
) {
  const { roomId } = actor;
  if (!Number.isSafeInteger(input.throughSeq) || input.throughSeq < 1) return err({ code: "invalid_range" } as const);
  const facts = await findRoomMemoryFacts(deps.db, actor, roomId);
  if (!facts || facts.personal) return err({ code: "room_not_found" } as const);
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
  if (
    input.throughSeq <= cursor &&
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
  const measure = (input: number, output: number, cost: number) => {
    usage.inputTokens += input;
    usage.outputTokens += output;
    usage.costUsd += cost;
  };
  const signal = input.signal ?? AbortSignal.timeout(120_000);
  try {
    candidates =
      messages.length === 0 ||
      input.throughSeq <= cursor ||
      !delta.some((event) => event.type === "message.posted" || event.type === "memory.contested")
        ? []
        : parseCandidates(
            await askMaintenanceModel(
              deps.agentRuntime,
              actor.workspaceId,
              EXTRACT_PROMPT,
              { messages, existing: related },
              signal,
              measure,
              { logger: deps.logger, stage: "extractor" },
            ),
          );
    for (const candidate of candidates) {
      const sources = messages.filter((source) => candidate.evidence.some((span) => span.seq === source.seq));
      const verification = parseVerification(
        await askMaintenanceModel(
          deps.agentRuntime,
          actor.workspaceId,
          VERIFY_PROMPT,
          { candidate, sources, existing: related },
          signal,
          measure,
          { logger: deps.logger, stage: "verifier" },
        ),
      );
      deps.logger.info("memory quality", {
        ...MEASUREMENT_CONFIGURATION,
        source: "verification",
        verdict: verification.verdict,
      });
      verified.push({ candidate, verification });
    }
  } catch {
    // ADR-0014: provider/schema errors may quote Room content, so only a stable reason leaves this boundary.
    deps.logger.info("memory maintenance", {
      outcome: "retry",
      reason: "model_unavailable",
      ...usage,
      coveredEvents: 0,
      pendingEvents: Math.max(0, facts.lastSeq - cursor),
      lagMs,
    });
    return err({ code: "model_unavailable" } as const);
  }
  const events: RoomEvent[] = [];
  let reports: OperationReport[] = [];
  let hygiene: Awaited<ReturnType<typeof inspectMaintenanceHygiene>>;
  const result = await deps.db.transaction(async (tx) => {
    const workspaceEnabled = await holdWorkspaceRoomMemory(tx, actor);
    if (!(await lockRoom(tx, actor, roomId))) return err({ code: "room_not_found" } as const);
    const current = await findRoomMemoryFacts(tx, actor, roomId);
    if (!current || current.personal) return err({ code: "room_not_found" } as const);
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
    if ((atCommit?.processedThroughSeq ?? 0) >= input.throughSeq) {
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
        verified,
      },
      events,
    );
    reports = applied.reports;
    hygiene = await inspectMaintenanceHygiene(tx, actor, roomId, input.throughSeq, deps.clock.now());
    if (!hygiene)
      await advanceMaintenance(
        tx,
        actor,
        roomId,
        input.throughSeq,
        atCommit?.hygieneAt ?? deps.clock.now(),
        deps.clock.now(),
      );
    return ok({ admitted: applied.admitted, replayed: false, processedThroughSeq: input.throughSeq });
  });
  if (result.ok)
    for (const report of reports)
      deps.logger.info(report.outcome === "refused" ? "memory maintenance refusal" : "memory maintenance operation", {
        ...report,
        ...MEASUREMENT_CONFIGURATION,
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
