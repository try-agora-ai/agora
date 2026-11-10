import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { holdWorkspaceRoomMemory } from "../identity/index.ts";
import { readPropagationAudience, visiblePropagationCollection } from "../library/index.ts";
import { dangerouslyDiscoverDigestCollections, listDigests, recordDigest } from "./collection-digest.repo.ts";
import type { DigestReference } from "./collection-digest.schema.ts";
import { digestWithdrawal } from "./digest-withdrawal.ts";
import { findItem } from "./memory.repo.ts";
import type { PropagationDeps } from "./propagate-memory.ts";
import { listDerivativeVersions } from "./propagation.repo.ts";
import { authorizedDerivatives, type DerivedMemoryView } from "./read-derived-memory.ts";

export type CollectionDigestView = {
  weekStart: string;
  entries: { kind: DigestReference["kind"]; versionId: string; memory: DerivedMemoryView | null }[];
};

function completedWeek(now: Date) {
  const end = new Date(now);
  end.setUTCHours(0, 0, 0, 0);
  end.setUTCDate(end.getUTCDate() - ((end.getUTCDay() + 6) % 7));
  return { start: new Date(end.getTime() - 7 * 86_400_000), end };
}

/** The system composes only the shared authorized audience, without a human author or a text-bearing cache. */
export async function generateCollectionDigest(deps: PropagationDeps, scope: WorkspaceScope, collectionId: string) {
  const now = deps.clock.now();
  const { start, end } = completedWeek(now);
  let validEntries = 0;
  const generated = await deps.db.transaction(async (tx) => {
    await holdWorkspaceRoomMemory(tx, scope);
    if ((await listDigests(tx, scope, collectionId)).some((digest) => digest.weekStart.getTime() === start.getTime()))
      return false;
    const audience = await readPropagationAudience(tx, scope);
    const readers = audience.readers.get(collectionId) ?? [];
    const firstReader = readers[0];
    if (!firstReader) return false;
    const rows = await listDerivativeVersions(tx, scope);
    const snapshots = await Promise.all(readers.map((reader) => authorizedDerivatives(tx, deps, reader, collectionId)));
    const entries: DigestReference[] = [];
    for (const row of rows
      .filter((row) => row.identity.collectionId === collectionId)
      .sort((a, b) => a.version.id.localeCompare(b.version.id))) {
      const withdrawal = await digestWithdrawal(tx, deps, firstReader, collectionId, row.version.id);
      if (withdrawal && withdrawal >= start && withdrawal < end) {
        entries.push({ kind: "withdrawn", versionId: row.version.id });
        continue;
      }
      if (
        row.version.createdAt < start ||
        row.version.createdAt >= end ||
        !snapshots.every((snapshot) => snapshot.some((item) => item.versionId === row.version.id))
      )
        continue;
      const primary = await findItem(tx, scope, row.identity.roomId, row.version.memoryVersionId);
      if (primary) entries.push({ kind: primary.supersedesId ? "superseded" : "added", versionId: row.version.id });
    }
    validEntries = entries.length;
    if (!entries.length) return false;
    return recordDigest(tx, scope, collectionId, start, entries, now);
  });
  deps.logger.info("collection memory digest", {
    outcome: generated ? "generated" : "unchanged",
    validEntries: generated ? validEntries : 0,
    modelCalls: 0,
    costUsd: 0,
  });
  return ok({ generated });
}

/** Every listing, search and pinned-week citation rechecks primary sources; empty authorized weeks are omitted. */
export async function readCollectionDigests(
  deps: PropagationDeps,
  auth: AuthContext,
  input: { collectionId: string; weekStart?: string; query?: string },
) {
  return deps.db.transaction(
    async (tx) => {
      if (!(await visiblePropagationCollection(tx, auth, input.collectionId)))
        return err({ code: "collection_not_found" } as const);
      const snapshots = await authorizedDerivatives(tx, deps, auth, input.collectionId);
      const result: CollectionDigestView[] = [];
      let invalidatedEntries = 0;
      const words = input.query?.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      for (const digest of await listDigests(tx, auth, input.collectionId)) {
        if (digest.clearedAt || (input.weekStart && digest.weekStart.toISOString() !== input.weekStart)) continue;
        const entries: CollectionDigestView["entries"] = [];
        for (const reference of digest.entries) {
          if (reference.kind === "withdrawn") {
            const withdrawal = await digestWithdrawal(tx, deps, auth, input.collectionId, reference.versionId);
            if (!withdrawal) invalidatedEntries++;
            else if (!words.length) entries.push({ ...reference, memory: null });
            continue;
          }
          const memory = snapshots.find((item) => item.versionId === reference.versionId);
          if (!memory) invalidatedEntries++;
          if (memory && words.every((word) => memory.statement.toLowerCase().includes(word)))
            entries.push({ ...reference, memory });
        }
        if (entries.length) result.push({ weekStart: digest.weekStart.toISOString(), entries });
      }
      deps.logger.info("collection memory digest read", {
        validEntries: result.reduce((sum, digest) => sum + digest.entries.length, 0),
        invalidatedEntries,
      });
      if (input.weekStart && !result.length) return err({ code: "memory_not_found" } as const);
      return ok(result);
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/** A durable Collection/week key makes the weekly schedule restart-safe and idempotent across workers. */
export async function generateDueCollectionDigests(deps: PropagationDeps, after?: string) {
  const page = await dangerouslyDiscoverDigestCollections(deps.db, after);
  for (const target of page) await generateCollectionDigest(deps, target, target.collectionId);
  return { after: page.length === 100 ? page.at(-1)?.collectionId : undefined };
}
