import type { Deps } from "../../deps.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { nameBasedUuid } from "../../platform/ids.ts";
import type { RoomEvent } from "../rooms/index.ts";
import { admitRoomMemoryIn, type MemorySystemActor } from "./admit-room-memory.ts";
import { type Candidate, PROCESSOR, type Verification } from "./maintenance-model.ts";
import { listPanelItems } from "./memory.repo.ts";
import { MEMORY_SIMILAR_FROM, similarity, statementHash } from "./statement.ts";

export type OperationReport = {
  operation: Verification["operation"];
  outcome: "admitted" | "refused";
  reason?: string;
  conflict?: boolean;
};
export type VerifiedCandidate = { candidate: Candidate; verification: Verification };

/** ADR-0116: automatic operation gates run under the Room lock, after independent verification. */
export async function applyMaintenanceOperations(
  tx: Tx,
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  actor: MemorySystemActor,
  input: {
    cursor: number;
    throughSeq: number;
    fromSeq: number;
    sourceSeqs: number[];
    excludedSeqs: number[];
    verified: VerifiedCandidate[];
    model?: string;
    pendingSeqs?: number[];
    pendingKey?: string;
  },
  events: RoomEvent[],
) {
  const { roomId } = actor;
  const { cursor, throughSeq, fromSeq, verified } = input;
  const sources = new Set(input.sourceSeqs);
  const excludedSeqs = new Set(input.excludedSeqs);
  let admitted = 0;
  const reports: OperationReport[] = [];
  const deferred: Candidate[] = [];
  for (const [index, { candidate, verification }] of verified.entries()) {
    const refusal =
      verification.verdict !== "supported"
        ? verification.verdict
        : !verification.relevant
          ? "irrelevant"
          : verification.sensitive
            ? "sensitive"
            : verification.operation === "NOOP"
              ? "noop"
              : (candidate.kind === "decision" || candidate.kind === "commitment") &&
                  !verification.explicitHumanAssertion
                ? "no_explicit_assertion"
                : undefined;
    if (refusal) {
      reports.push({ outcome: "refused", reason: refusal, operation: verification.operation });
      if (
        refusal === "ambiguous" &&
        candidate.evidence.some((span) => span.seq > cursor || input.pendingSeqs?.includes(span.seq))
      )
        deferred.push(candidate);
      continue;
    }
    const liveItems = await listPanelItems(tx, actor, roomId);
    const target = liveItems.find((item) => item.id === verification.targetId);
    const changesAgreement = [candidate.kind, target?.kind].some(
      (kind) => kind === "decision" || kind === "commitment",
    );
    if (
      verification.operation !== "ADD" &&
      (!target ||
        (changesAgreement && !verification.explicitHumanAssertion) ||
        (verification.operation === "REINFORCE" && target.kind !== candidate.kind))
    ) {
      reports.push({ outcome: "refused", reason: "invalid_operation", operation: verification.operation });
      continue;
    }
    if (candidate.evidence.length === 0 || !candidate.evidence.every((span) => sources.has(span.seq))) {
      reports.push({ outcome: "refused", reason: "invalid_evidence", operation: verification.operation });
      continue;
    }
    if (candidate.evidence.every((span) => excludedSeqs.has(span.seq))) {
      reports.push({ outcome: "refused", reason: "excluded_evidence", operation: verification.operation });
      continue;
    }
    if (!candidate.evidence.some((span) => span.seq > cursor || input.pendingSeqs?.includes(span.seq))) {
      reports.push({ outcome: "refused", reason: "no_new_primary_evidence", operation: verification.operation });
      continue;
    }
    if (
      verification.operation === "ADD" &&
      !verification.conflictWithId &&
      liveItems.some(
        (item) =>
          statementHash(item.statement) !== statementHash(candidate.statement) &&
          similarity(item.statement, candidate.statement) >= MEMORY_SIMILAR_FROM,
      )
    ) {
      reports.push({ outcome: "refused", reason: "similar_candidate", operation: verification.operation });
      continue;
    }
    if (admitted >= 3) {
      reports.push({ outcome: "refused", reason: "batch_full", operation: verification.operation });
      deferred.push(candidate);
      continue;
    }
    const changed = await admitRoomMemoryIn(
      tx,
      deps,
      actor,
      {
        ...candidate,
        roomId,
        eventId: nameBasedUuid(
          `memory:${actor.workspaceId}:${roomId}:${cursor}:${throughSeq}:${index}:${input.pendingKey ?? ""}`,
        ),
        processedFromSeq: fromSeq,
        processedThroughSeq: throughSeq,
        extractor: { ...PROCESSOR, model: input.model ?? PROCESSOR.model, configuration: "room-extractor-v1" },
        verifier: { ...PROCESSOR, model: input.model ?? PROCESSOR.model, configuration: "room-verifier-v1" },
        verdict: "supported",
        validatedAt: deps.clock.now(),
        validFrom:
          verification.operation === "REINFORCE" && target
            ? target.validFrom
            : (verification.validFrom ?? new Date(Number.NaN)),
        ...(verification.operation === "REINFORCE" && target
          ? {
              statement: target.statement,
              ...(target.validTo && { validTo: target.validTo }),
              operation: "REINFORCE" as const,
            }
          : verification.validTo
            ? { validTo: verification.validTo }
            : {}),
        ...(verification.operation !== "REINFORCE" &&
          verification.assigneeUserId && { assigneeUserId: verification.assigneeUserId }),
        ...(verification.operation !== "REINFORCE" && verification.dueAt && { dueAt: verification.dueAt }),
        ...(verification.operation === "REINFORCE" && target
          ? {
              ...(target.assigneeUserId && { assigneeUserId: target.assigneeUserId }),
              ...(target.dueAt && { dueAt: target.dueAt }),
              rationale: target.rationale ?? "",
            }
          : {}),
        ...(verification.conflictWithId && { conflictWithId: verification.conflictWithId }),
        ...(verification.operation !== "ADD" && target && { supersedesId: target.id }),
        ...(verification.operation === "RESOLVE" &&
          target?.conflictWithId && { operation: "RESOLVE" as const, resolvesId: target.conflictWithId }),
      },
      events,
    );
    if (changed.ok && !changed.value.resent) {
      admitted++;
      reports.push({
        operation: verification.operation,
        outcome: "admitted",
        conflict: verification.conflictWithId !== undefined,
      });
    }
    if (!changed.ok)
      reports.push({ outcome: "refused", reason: changed.error.code, operation: verification.operation });
  }
  return { admitted, reports, deferred };
}
