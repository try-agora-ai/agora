import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok } from "../../platform/result.ts";
import { readPropagationAudience, visiblePropagationCollection } from "../library/index.ts";
import { canReadDerivedMemory } from "../policy/index.ts";
import { findEventsBySeqs } from "../rooms/index.ts";
import { findItem } from "./memory.repo.ts";
import type { PropagationDeps } from "./propagate-memory.ts";
import { listDerivativeVersions, listPropagationRoutes, primaryCollectionIds } from "./propagation.repo.ts";
import { distributionAllowed } from "./propagation-access.ts";
import { recallMemory } from "./recall-memory.ts";

export type DerivedMemoryView = {
  derivativeId: string;
  versionId: string;
  collectionId: string;
  roomId: string;
  memoryId: string;
  memoryVersionId: string;
  statement: string;
  rationale: string | null;
  operationAuthor: "system";
  sources: { seq: number; at: string; authorType: "user" | "agent" | "system"; authorId: string | null }[];
};

/** One authorized snapshot for search, citation and company aggregation; no text-bearing derivative cache exists. */
export async function authorizedDerivatives(tx: Tx, deps: PropagationDeps, auth: AuthContext, collectionId?: string) {
  const audience = await readPropagationAudience(tx, auth);
  const rows = await listDerivativeVersions(tx, auth);
  const routes = await listPropagationRoutes(tx, auth);
  const memo = new Map<string, string[] | null>();
  const sourceItems = new Map<string, Awaited<ReturnType<typeof recallMemory>>>();
  const valid = async (row: (typeof rows)[number], visiting = new Set<string>()): Promise<string[] | null> => {
    if (memo.has(row.version.id)) return memo.get(row.version.id) ?? null;
    if (visiting.has(row.version.id)) return null;
    visiting.add(row.version.id);
    const route = routes.find((entry) => entry.id === row.version.routeId);
    const destinationReadable = (audience.readers.get(row.identity.collectionId) ?? []).some(
      (person) => person.userId === auth.userId,
    );
    const shapeValid =
      !!route && route.roomId === row.identity.roomId && route.collectionId === row.identity.collectionId;
    let collections = await primaryCollectionIds(tx, auth, row.version.memoryVersionId);
    if (row.version.parentVersionId) {
      const parent = rows.find((entry) => entry.version.id === row.version.parentVersionId);
      const ancestry = parent && (await valid(parent, visiting));
      if (
        !parent ||
        !ancestry ||
        route?.viaCollectionId !== parent.identity.collectionId ||
        parent.version.memoryVersionId !== row.version.memoryVersionId ||
        parent.identity.chainId !== row.identity.chainId ||
        parent.identity.roomId !== row.identity.roomId
      )
        return null;
      collections = [...collections, ...ancestry, parent.identity.collectionId];
    } else if (route?.viaCollectionId) return null;
    if (!sourceItems.has(row.identity.roomId))
      sourceItems.set(
        row.identity.roomId,
        await recallMemory(deps, auth, { roomId: row.identity.roomId, kind: "decision" }, tx),
      );
    const source = sourceItems.get(row.identity.roomId);
    const matching =
      source?.ok &&
      source.value.some(
        (item) =>
          item.status === "active" &&
          item.memoryId === row.identity.chainId &&
          item.versionId === row.version.memoryVersionId,
      );
    const sourceReadable = collections.map((id) =>
      (audience.readers.get(id) ?? []).some((person) => person.userId === auth.userId),
    );
    const readable = canReadDerivedMemory({
      destinationReadable,
      sourceReadable: [!!matching, ...sourceReadable],
      valid: shapeValid,
    });
    const distributable =
      readable &&
      (await distributionAllowed(tx, deps, auth, audience, {
        roomId: row.identity.roomId,
        collectionIds: collections,
        destinationId: row.identity.collectionId,
      }));
    const result = distributable ? collections : null;
    memo.set(row.version.id, result);
    return result;
  };
  const result: DerivedMemoryView[] = [];
  const seen = new Set<string>();
  let invalidated = 0;
  for (const row of rows.sort((a, b) => b.version.id.localeCompare(a.version.id))) {
    if (collectionId && row.identity.collectionId !== collectionId) continue;
    if (seen.has(row.identity.id)) continue;
    if (!(await valid(row))) {
      invalidated++;
      continue;
    }
    const source = sourceItems.get(row.identity.roomId);
    const memory = source?.ok && source.value.find((item) => item.versionId === row.version.memoryVersionId);
    if (!memory) continue;
    const events = await findEventsBySeqs(
      tx,
      auth,
      row.identity.roomId,
      memory.sources.map((item) => item.seq),
    );
    // The source, rather than an index result or a derived text, is the only content served.
    const primary = await findItem(tx, auth, row.identity.roomId, row.version.memoryVersionId);
    if (!primary) continue;
    result.push({
      derivativeId: row.identity.id,
      versionId: row.version.id,
      collectionId: row.identity.collectionId,
      roomId: row.identity.roomId,
      memoryId: memory.memoryId,
      memoryVersionId: memory.versionId,
      statement: primary.statement,
      rationale: primary.rationale,
      operationAuthor: "system",
      sources: events.map((event) => ({
        seq: event.seq,
        at: event.createdAt.toISOString(),
        authorType: event.author.type,
        authorId: event.author.type === "system" ? null : event.author.id,
      })),
    });
    seen.add(row.identity.id);
  }
  if (invalidated > 0)
    deps.logger.info("memory invalidation", { outcome: "observed", layer: "derivative", count: invalidated });
  return result;
}

/** Collection content remains separate from editorial uploads; queries and old citation refs always reauthorize. */
export async function readCollectionMemory(
  deps: PropagationDeps,
  auth: AuthContext,
  input: {
    collectionId: string;
    query?: string | undefined;
    derivativeId?: string;
    versionId?: string;
  },
) {
  return deps.db.transaction(
    async (tx) => {
      if (!(await visiblePropagationCollection(tx, auth, input.collectionId)))
        return err({ code: "collection_not_found" } as const);
      const words = input.query?.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      const items = (await authorizedDerivatives(tx, deps, auth, input.collectionId)).filter(
        (item) =>
          (!input.derivativeId || item.derivativeId === input.derivativeId) &&
          (!input.versionId || item.versionId === input.versionId) &&
          words.every((word) => `${item.statement} ${item.rationale ?? ""}`.toLowerCase().includes(word)),
      );
      if ((input.derivativeId || input.versionId) && items.length === 0)
        return err({ code: "memory_not_found" } as const);
      return ok(items);
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/** No names, totals or hidden-source hints are added to the requester's authorized company view. */
export async function readCompanyMemory(
  deps: PropagationDeps,
  auth: AuthContext,
  input: { query?: string | undefined } = {},
) {
  return deps.db.transaction(
    async (tx) => {
      const words = input.query?.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      const items = await authorizedDerivatives(tx, deps, auth);
      const seen = new Set<string>();
      return ok(
        items.filter((item) => {
          if (seen.has(item.memoryVersionId) || !words.every((word) => item.statement.toLowerCase().includes(word)))
            return false;
          seen.add(item.memoryVersionId);
          return true;
        }),
      );
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
