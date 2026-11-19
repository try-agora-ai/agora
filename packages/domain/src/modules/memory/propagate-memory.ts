import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok } from "../../platform/result.ts";
import { holdWorkspaceRoomMemory, readWorkspaceRoomMemory } from "../identity/index.ts";
import { holdPropagationCollections, readPropagationAudience, visiblePropagationCollection } from "../library/index.ts";
import { canAdmitRoomMemory } from "../policy/index.ts";
import { findRoomMemoryFacts, lockRoom, requireRoomAccess } from "../rooms/index.ts";
import type { MemorySystemActor } from "./admit-room-memory.ts";
import {
  insertPropagationRoute,
  listPropagationRoutes,
  primaryCollectionIds,
  recordDerivative,
} from "./propagation.repo.ts";
import { distributionAllowed } from "./propagation-access.ts";
import { readMemoryItems } from "./recall-memory.ts";

export type PropagationDeps = Pick<Deps, "db" | "logger" | "clock">;

/** ADR-0026: protect audiences first, then the primary Room, then destination/source Collections in id order. */
async function holdPropagation(tx: Tx, actor: MemorySystemActor) {
  await holdWorkspaceRoomMemory(tx, actor);
  if (!(await lockRoom(tx, actor, actor.roomId))) return false;
  return true;
}

export async function configureMemoryPropagation(
  deps: PropagationDeps,
  auth: AuthContext,
  input: {
    roomId: string;
    collectionId: string;
    viaCollectionId?: string;
  },
) {
  const actor: MemorySystemActor = { type: "room_memory", workspaceId: auth.workspaceId, roomId: input.roomId };
  const configured = await deps.db.transaction(async (tx) => {
    if (!(await holdPropagation(tx, actor))) return err({ code: "room_not_found" } as const);
    const room = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
    if (!room.ok || room.value.kind !== "room") return err({ code: "room_not_found" } as const);
    await holdPropagationCollections(tx, actor);
    const destination = await visiblePropagationCollection(tx, auth, input.collectionId);
    if (!destination) return err({ code: "collection_not_found" } as const);
    if (!destination.canConfigure) return err({ code: "forbidden" } as const);
    const routes = await listPropagationRoutes(tx, auth, input.roomId);
    const existing = routes.find((route) => route.collectionId === input.collectionId);
    if (existing && existing.viaCollectionId !== (input.viaCollectionId ?? null))
      return err({ code: "propagation_route_conflict" } as const);
    const upstreamIds: string[] = [];
    let via = input.viaCollectionId;
    while (via) {
      if (via === input.collectionId || upstreamIds.includes(via))
        return err({ code: "propagation_route_conflict" } as const);
      if (!(await visiblePropagationCollection(tx, auth, via))) return err({ code: "collection_not_found" } as const);
      upstreamIds.push(via);
      const previous = routes.find((route) => route.collectionId === via);
      if (!previous) return err({ code: "propagation_route_conflict" } as const);
      via = previous.viaCollectionId ?? undefined;
    }
    const audience = await readPropagationAudience(tx, auth);
    const sources = await readMemoryItems(tx, auth, deps.clock.now(), { roomId: input.roomId, kind: "decision" });
    const originIds = (
      await Promise.all(sources.map((source) => primaryCollectionIds(tx, auth, source.versionId)))
    ).flat();
    if (
      !(await distributionAllowed(tx, deps, auth, audience, {
        roomId: input.roomId,
        destinationId: input.collectionId,
        collectionIds: [...new Set([...upstreamIds, ...originIds])],
      }))
    )
      return err({ code: "propagation_would_widen_access" } as const);
    if (!existing) await insertPropagationRoute(tx, auth, { ...input, at: deps.clock.now() });
    return ok({ configured: true });
  });
  if (configured.ok) await propagateRoomMemory(deps, actor);
  deps.logger.info("audit", {
    action: "memory.propagation_configured",
    actorType: "user",
    actorId: toPublicId("user", auth.userId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    roomId: toPublicId("room", input.roomId),
    collectionId: toPublicId("collection", input.collectionId),
    outcome: configured.ok ? "configured" : "refused",
  });
  return configured;
}

/** The system is limited to the primary Room and previously authorized routes. A retry repairs all descendants. */
export async function propagateRoomMemory(deps: PropagationDeps, actor: MemorySystemActor) {
  const audit: Record<string, string>[] = [];
  const result = await deps.db.transaction(async (tx) => {
    if (!(await holdPropagation(tx, actor))) return err({ code: "room_not_found" } as const);
    const facts = await findRoomMemoryFacts(tx, actor, actor.roomId);
    const enabled = !!facts?.memoryEnabled && (await readWorkspaceRoomMemory(tx, actor));
    if (
      !facts ||
      !canAdmitRoomMemory(actor, {
        ...facts,
        workspaceId: actor.workspaceId,
        roomId: actor.roomId,
        memoryEnabled: enabled,
      })
    )
      return err({ code: "room_not_found" } as const);
    const routes = await listPropagationRoutes(tx, actor, actor.roomId);
    if (routes.length === 0) return ok({ added: 0 });
    await holdPropagationCollections(tx, actor);
    const audience = await readPropagationAudience(tx, actor);
    const sources = (
      await readMemoryItems(tx, actor, deps.clock.now(), { roomId: actor.roomId, kind: "decision" })
    ).filter((item) => item.status === "active");
    let added = 0;
    for (const source of sources) {
      const origins = await primaryCollectionIds(tx, actor, source.versionId);
      const completed = new Map<string, { versionId: string; collections: string[] }>();
      const pending = [...routes];
      for (let pass = 0; pass < routes.length; pass++) {
        for (const route of [...pending]) {
          const parent = route.viaCollectionId ? completed.get(route.viaCollectionId) : undefined;
          if (route.viaCollectionId && !parent) continue;
          const collections = [
            ...new Set([
              ...origins,
              ...(parent?.collections ?? []),
              ...(route.viaCollectionId ? [route.viaCollectionId] : []),
            ]),
          ];
          if (
            !(await distributionAllowed(tx, deps, actor, audience, {
              roomId: actor.roomId,
              destinationId: route.collectionId,
              collectionIds: collections,
            }))
          )
            continue;
          const written = await recordDerivative(tx, actor, {
            roomId: actor.roomId,
            chainId: source.memoryId,
            collectionId: route.collectionId,
            memoryVersionId: source.versionId,
            routeId: route.id,
            parentVersionId: parent?.versionId ?? null,
            at: deps.clock.now(),
          });
          if (written.added) {
            added++;
            audit.push({
              action: "memory.propagated",
              actorType: "system",
              workspaceId: toPublicId("workspace", actor.workspaceId),
              roomId: toPublicId("room", actor.roomId),
              collectionId: toPublicId("collection", route.collectionId),
              derivativeId: toPublicId("memoryDerivative", written.identity.id),
              versionId: toPublicId("memoryDerivativeVersion", written.version.id),
              memoryId: toPublicId("memory", source.versionId),
            });
          }
          completed.set(route.collectionId, { versionId: written.version.id, collections });
          pending.splice(pending.indexOf(route), 1);
        }
        if (!pending.length) break;
      }
    }
    return ok({ added });
  });
  // Audit describes committed versions; a failed transaction must not announce derivatives that never existed.
  if (result.ok) {
    for (const fields of audit) deps.logger.info("audit", fields);
    deps.logger.info("memory propagation", { outcome: "processed", added: result.value.added });
  }
  return result;
}

export { readCollectionMemory } from "./read-derived-memory.ts";
