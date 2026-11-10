import { type MemoryKind, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { ok } from "../../platform/result.ts";
import { findEventsBySeqs } from "../rooms/index.ts";
import { findChain, listPanelItems } from "./memory.repo.ts";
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
  status: "active" | "conflicted" | "superseded";
  confirmedBy: string | null;
  sources: { seq: number; at: string }[];
};
export type RecalledMemory = RoomMemorySource & { ref: string };

/** ADR-0116: every read resolves validity, invalidation, access and primary sources again, including history. */
export async function recallMemory(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; query?: string; kind?: MemoryKind; includeHistory?: boolean; upTo?: number },
  transaction?: Tx,
) {
  const read = async (tx: Tx) => {
    const access = await readMemoryAccess(tx, deps.logger, auth, input.roomId);
    if (!access.ok) return access;
    if (!access.value.memoryEnabled || access.value.personal) return ok<RecalledMemory[]>([]);
    return ok(await readMemoryItems(tx, auth, deps.clock.now(), input));
  };
  return transaction
    ? read(transaction)
    : deps.db.transaction(read, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function readMemoryItems(
  db: Db | Tx,
  auth: WorkspaceScope,
  now: Date,
  input: { roomId: string; query?: string; kind?: MemoryKind; includeHistory?: boolean; upTo?: number },
) {
  const heads = await listPanelItems(db, auth, input.roomId);
  const result: RecalledMemory[] = [];
  const words = input.query?.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const head of heads) {
    const chain = await findChain(db, auth, input.roomId, head.id);
    const current = chain.find(
      (item) =>
        !item.erased &&
        !item.contestedAt &&
        item.validFrom <= now &&
        (item.validTo === null || item.validTo > now) &&
        ["active", "superseded", "conflicted"].includes(item.status),
    );
    for (const item of chain) {
      const historic = input.includeHistory && item.status === "superseded" && item.validFrom <= now;
      if (item !== current && !historic) continue;
      if (item.roomId === null) continue;
      if (item.erased || item.contestedAt || !["active", "superseded", "conflicted"].includes(item.status)) continue;
      if (input.kind && item.kind !== input.kind) continue;
      if (!words.every((word) => `${item.statement} ${item.rationale ?? ""}`.toLowerCase().includes(word))) continue;
      if (!item.sourceSeqs.length || item.sourceSeqs.some((seq) => seq > (input.upTo ?? Infinity))) continue;
      const events = await findEventsBySeqs(db, auth, input.roomId, item.sourceSeqs);
      if (events.length !== item.sourceSeqs.length || events.some((event) => event.type !== "message.posted")) continue;
      result.push({
        ref: toPublicId("memory", item.id),
        sourceKind: "room_memory",
        kind: item.kind,
        title: `${item.status === "conflicted" ? "CONFLICT — unresolved" : historic && item !== current ? "Historical" : "Current"} ${item.kind}`,
        snippet: [item.statement, item.rationale].filter(Boolean).join("\n"),
        workspaceId: item.workspaceId,
        roomId: item.roomId,
        memoryId: chain.at(-1)?.id ?? item.id,
        versionId: item.id,
        recordedAt: item.recordedAt.toISOString(),
        validFrom: item.validFrom.toISOString(),
        validTo: item.validTo?.toISOString() ?? null,
        status: item.status === "conflicted" ? "conflicted" : item === current ? "active" : "superseded",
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
    const row = `<memory ref="${item.ref}" room="${toPublicId("room", item.roomId)}" item="${toPublicId("memory", item.memoryId)}" version="${toPublicId("memory", item.versionId)}" status="${item.status}" valid_from="${item.validFrom}" valid_to="${item.validTo ?? ""}" recorded_at="${item.recordedAt}">\n${item.title}: ${inert(item.snippet)}${item.confirmedBy ? ` (confirmed by ${toPublicId("user", item.confirmedBy)})` : ""}\n${item.sources.map((source) => `<source seq="${source.seq}" at="${source.at}"/>`).join("\n")}\n</memory>`;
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
  return sources.filter(
    (source) =>
      source.workspaceId !== auth.workspaceId ||
      source.roomId !== roomId ||
      !current.value.some((item) => matchesMemorySource(source, item)),
  ).length;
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
    item.confirmedBy === source.confirmedBy &&
    JSON.stringify(item.sources) === JSON.stringify(source.sources)
  );
}
