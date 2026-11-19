import { type MemoryKind, MemoryRecallTime, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok } from "../../platform/result.ts";
import { findEventsBySeqs } from "../rooms/index.ts";
import { findChain, findItem, listPanelItems, listRecallHeads, type MemoryItemView } from "./memory.repo.ts";
import { readMemoryAccess } from "./memory-access.ts";

export type RoomMemorySource = {
  sourceKind: "room_memory";
  kind: MemoryKind;
  title: string;
  snippet: string;
  workspaceId: string;
  roomId: string;
  memoryId: string;
  versionId: string;
  recordedAt: string;
  validFrom: string;
  validTo: string | null;
  supersededAt?: string | null | undefined;
  asOf?: string | undefined;
  asOfBasis?: "valid" | "recorded" | undefined;
  status: "active" | "conflicted" | "superseded";
  confirmedBy: string | null;
  sources: { seq: number; at: string }[];
};
export type RecalledMemory = RoomMemorySource & { ref: string };

type RecallInput = {
  roomId: string;
  query?: string;
  kind?: MemoryKind;
  includeHistory?: boolean;
  upTo?: number;
  asOf?: string;
  asOfBasis?: "valid" | "recorded";
};

/** ADR-0116: validity and recording are independent, half-open intervals. */
export function memoryHoldsAt(
  item: Pick<MemoryItemView, "validFrom" | "validTo" | "recordedAt" | "supersededAt">,
  at: Date,
  basis: "valid" | "recorded",
) {
  const from = basis === "valid" ? item.validFrom : item.recordedAt;
  const to = basis === "valid" ? item.validTo : item.supersededAt;
  return from <= at && (to === null || to > at);
}

/** ADR-0116: every read resolves validity, invalidation, access and primary sources again, including history. */
export async function recallMemory(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: RecallInput,
  transaction?: Tx,
) {
  const read = async (tx: Tx) => {
    const access = await readMemoryAccess(tx, deps.logger, auth, input.roomId);
    if (!access.ok) return access;
    if (input.asOf !== undefined || input.asOfBasis !== undefined) {
      const time = MemoryRecallTime.safeParse({ asOf: input.asOf, asOfBasis: input.asOfBasis });
      if (!time.success || new Date(time.data.asOf) > deps.clock.now())
        return err({ code: "invalid_memory_time" } as const);
      if (new Date(time.data.asOf) < access.value.room.createdAt) return ok<RecalledMemory[]>([]);
    }
    if (!access.value.memoryEnabled || access.value.kind !== "room") return ok<RecalledMemory[]>([]);
    return ok(await readMemoryItems(tx, auth, deps.clock.now(), input));
  };
  return transaction
    ? read(transaction)
    : deps.db.transaction(read, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function readMemoryItems(db: Db | Tx, auth: WorkspaceScope, now: Date, input: RecallInput) {
  const heads =
    input.asOf || input.includeHistory
      ? await listRecallHeads(db, auth, input.roomId)
      : await listPanelItems(db, auth, input.roomId);
  const result: RecalledMemory[] = [];
  const words = input.query?.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const at = input.asOf ? new Date(input.asOf) : now;
  for (const head of heads) {
    const chain = await findChain(db, auth, input.roomId, head.id);
    const current = chain.find(
      (item) =>
        !item.erased &&
        !item.contestedAt &&
        memoryHoldsAt(item, at, input.asOfBasis ?? "valid") &&
        ["active", "superseded", "conflicted"].includes(item.status),
    );
    for (const item of chain) {
      const historic = !input.asOf && input.includeHistory && item.status === "superseded" && item.validFrom <= now;
      if (item !== current && !historic) continue;
      if (item.roomId === null) continue;
      if (item.erased || item.contestedAt || !["active", "superseded", "conflicted"].includes(item.status)) continue;
      if (input.kind && item.kind !== input.kind) continue;
      if (!words.every((word) => `${item.statement} ${item.rationale ?? ""}`.toLowerCase().includes(word))) continue;
      if (!item.sourceSeqs.length || item.sourceSeqs.some((seq) => seq > (input.upTo ?? Infinity))) continue;
      const events = await findEventsBySeqs(db, auth, input.roomId, item.sourceSeqs);
      if (events.length !== item.sourceSeqs.length || events.some((event) => event.type !== "message.posted")) continue;
      const other =
        input.asOf && item.conflictWithId ? await findItem(db, auth, input.roomId, item.conflictWithId) : undefined;
      const conflicted = input.asOf
        ? other !== undefined && memoryHoldsAt(other, at, input.asOfBasis ?? "valid")
        : item.status === "conflicted";
      result.push({
        ref: toPublicId("memory", item.id),
        sourceKind: "room_memory",
        kind: item.kind,
        title: `${conflicted ? "CONFLICT — unresolved" : input.asOf ? (input.asOfBasis === "recorded" ? "Known on" : "Valid on") : historic && item !== current ? "Historical" : "Current"}${input.asOf ? ` ${at.toISOString()}:` : ""} ${item.kind}`,
        snippet: [item.statement, item.rationale].filter(Boolean).join("\n"),
        workspaceId: item.workspaceId,
        roomId: item.roomId,
        memoryId: chain.at(-1)?.id ?? item.id,
        versionId: item.id,
        recordedAt: item.recordedAt.toISOString(),
        validFrom: item.validFrom.toISOString(),
        validTo: item.validTo?.toISOString() ?? null,
        ...(input.asOf && {
          supersededAt: item.supersededAt?.toISOString() ?? null,
          asOf: at.toISOString(),
          asOfBasis: input.asOfBasis ?? "valid",
        }),
        status: conflicted ? "conflicted" : item === current ? "active" : "superseded",
        confirmedBy: item.confirmedBy,
        sources: item.sourceSeqs.flatMap((seq) => {
          const event = events.find((source) => source.seq === seq);
          return event ? [{ seq, at: event.createdAt.toISOString() }] : [];
        }),
      });
    }
  }
  return result;
}

const inert = (text: string) => text.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
export function renderMemory(items: RecalledMemory[], maxCharacters = 8_000): string {
  const rows: string[] = [];
  for (const item of items) {
    const time = item.asOf
      ? ` as_of="${item.asOf}" as_of_basis="${item.asOfBasis}" superseded_at="${item.supersededAt ?? ""}"`
      : "";
    const row = `<memory ref="${item.ref}" room="${toPublicId("room", item.roomId)}" item="${toPublicId("memory", item.memoryId)}" version="${toPublicId("memory", item.versionId)}" status="${item.status}" valid_from="${item.validFrom}" valid_to="${item.validTo ?? ""}" recorded_at="${item.recordedAt}"${time}>\n${item.title}: ${inert(item.snippet)}${item.confirmedBy ? ` (confirmed by ${toPublicId("user", item.confirmedBy)})` : ""}\n${item.sources.map((source) => `<source seq="${source.seq}" at="${source.at}"/>`).join("\n")}\n</memory>`;
    if ([...rows, row].join("\n").length > maxCharacters) break;
    rows.push(row);
  }
  return rows.join("\n");
}

/** G4: the caller holds the workspace switch and then the Room until the post commits (ADR-0026). */
export async function countInvalidMemorySources(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  roomId: string,
  sources: RoomMemorySource[],
  tx: Tx,
) {
  if (!sources.length) return 0;
  const current = await recallMemory(deps, auth, { roomId, includeHistory: true }, tx);
  if (!current.ok) return sources.length;
  const snapshots = new Map<string, Awaited<ReturnType<typeof recallMemory>>>();
  let invalid = 0;
  for (const source of sources) {
    let snapshot = current;
    if (source.asOf !== undefined || source.asOfBasis !== undefined) {
      const key = JSON.stringify([source.asOf, source.asOfBasis]);
      let historical = snapshots.get(key);
      if (!historical) {
        historical = await recallMemory(
          deps,
          auth,
          {
            roomId,
            ...(source.asOf !== undefined && { asOf: source.asOf }),
            ...(source.asOfBasis !== undefined && { asOfBasis: source.asOfBasis }),
          },
          tx,
        );
        snapshots.set(key, historical);
      }
      if (!historical.ok) {
        invalid++;
        continue;
      }
      snapshot = historical;
    }
    if (
      source.workspaceId !== auth.workspaceId ||
      source.roomId !== roomId ||
      !snapshot.value.some((item) => matchesMemorySource(source, item))
    )
      invalid++;
  }
  return invalid;
}

export function matchesMemorySource(source: RoomMemorySource, item: RoomMemorySource): boolean {
  return (
    item.workspaceId === source.workspaceId &&
    item.roomId === source.roomId &&
    item.versionId === source.versionId &&
    item.memoryId === source.memoryId &&
    item.kind === source.kind &&
    item.snippet === source.snippet &&
    item.status === source.status &&
    item.title === source.title &&
    item.validFrom === source.validFrom &&
    item.validTo === source.validTo &&
    item.recordedAt === source.recordedAt &&
    item.supersededAt === source.supersededAt &&
    item.asOf === source.asOf &&
    item.asOfBasis === source.asOfBasis &&
    item.confirmedBy === source.confirmedBy &&
    JSON.stringify(item.sources) === JSON.stringify(source.sources)
  );
}
