import { sql } from "drizzle-orm";
import { check, foreignKey, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { user, workspace } from "../identity/index.ts";
import { collection } from "../library/index.ts";
import { room } from "../rooms/index.ts";
import { memoryItem } from "./memory.schema.ts";

/** ADR-0116: an explicit destination route; no editorial document or borrowed human author. */
export const memoryPropagationRoute = pgTable(
  "memory_propagation_route",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    roomId: uuid("room_id").notNull(),
    collectionId: uuid("collection_id").notNull(),
    viaCollectionId: uuid("via_collection_id"),
    configuredBy: uuid("configured_by")
      .notNull()
      .references(() => user.id),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    unique("memory_propagation_route_workspace_id_id_key").on(t.workspaceId, t.id),
    unique("memory_propagation_route_destination_key").on(t.workspaceId, t.roomId, t.collectionId),
    foreignKey({ columns: [t.workspaceId, t.roomId], foreignColumns: [room.workspaceId, room.id] }),
    foreignKey({ columns: [t.workspaceId, t.collectionId], foreignColumns: [collection.workspaceId, collection.id] }),
    foreignKey({
      columns: [t.workspaceId, t.viaCollectionId],
      foreignColumns: [collection.workspaceId, collection.id],
    }),
    check(
      "memory_propagation_route_not_self_check",
      sql`${t.viaCollectionId} is null or ${t.viaCollectionId} <> ${t.collectionId}`,
    ),
  ],
);

/** Stable identity across primary-source replacements and retries. No derivative stores a copy of source text. */
export const memoryDerivative = pgTable(
  "memory_derivative",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    roomId: uuid("room_id").notNull(),
    chainId: uuid("chain_id").notNull(),
    collectionId: uuid("collection_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    unique("memory_derivative_workspace_id_id_key").on(t.workspaceId, t.id),
    unique("memory_derivative_chain_destination_key").on(t.workspaceId, t.chainId, t.collectionId),
    foreignKey({ columns: [t.workspaceId, t.roomId], foreignColumns: [room.workspaceId, room.id] }),
    foreignKey({ columns: [t.workspaceId, t.chainId], foreignColumns: [memoryItem.workspaceId, memoryItem.id] }),
    foreignKey({ columns: [t.workspaceId, t.collectionId], foreignColumns: [collection.workspaceId, collection.id] }),
  ],
);

/** Immutable versions pin every hop; revocation/erasure is checked at the primary source on every read. */
export const memoryDerivativeVersion = pgTable(
  "memory_derivative_version",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    derivativeId: uuid("derivative_id").notNull(),
    memoryVersionId: uuid("memory_version_id").notNull(),
    routeId: uuid("route_id").notNull(),
    parentVersionId: uuid("parent_version_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    unique("memory_derivative_version_workspace_id_id_key").on(t.workspaceId, t.id),
    unique("memory_derivative_version_source_key").on(t.workspaceId, t.derivativeId, t.memoryVersionId, t.routeId),
    foreignKey({
      columns: [t.workspaceId, t.derivativeId],
      foreignColumns: [memoryDerivative.workspaceId, memoryDerivative.id],
    }),
    foreignKey({
      columns: [t.workspaceId, t.memoryVersionId],
      foreignColumns: [memoryItem.workspaceId, memoryItem.id],
    }),
    foreignKey({
      columns: [t.workspaceId, t.routeId],
      foreignColumns: [memoryPropagationRoute.workspaceId, memoryPropagationRoute.id],
    }),
    foreignKey({ columns: [t.workspaceId, t.parentVersionId], foreignColumns: [t.workspaceId, t.id] }),
  ],
);
