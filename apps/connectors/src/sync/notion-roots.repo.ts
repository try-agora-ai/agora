import { and, eq } from "drizzle-orm";
import type { Db } from "../db/db.ts";
import { connector, notionRoot } from "../db/schema.ts";
import { lockConnector } from "./sync.repo.ts";

// #318: the only functions that touch `notion_root` and the columns of the roots' read on `connector`. Each one is
// limited to the workspace it is given.

/** A root of Notion as a read found it. */
export type StoredRoot = { nodeId: string; kind: "page" | "database"; title: string };

// Rows per insert: Postgres takes at most 65,535 parameters in one statement, and a row has seven.
const ROOTS_PER_INSERT = 1_000;

/**
 * The read under way of the connector's roots, or `readId` as a new one when none is; the code of the last one that
 * stopped goes. Undefined for a connector the workspace lacks.
 */
export async function claimRootsRead(
  db: Db,
  workspaceId: string,
  connectorId: string,
  readId: string,
): Promise<string | undefined> {
  return db.transaction(async (tx) => {
    const row = await lockConnector(tx, workspaceId, connectorId);
    if (!row) return undefined;
    const claimed = row.rootsReadId ?? readId;
    await tx
      .update(connector)
      .set({ rootsReadId: claimed, rootsReadErrorCode: null })
      .where(and(eq(connector.workspaceId, workspaceId), eq(connector.id, connectorId)));
    return claimed;
  });
}

/**
 * The read `readId` ended with `roots`, Notion as of `startedAt`: they replace the connector's in one transaction, so
 * a listing sees the ones before or these, never a part. False, with nothing written, for a read that is no longer
 * the connector's.
 */
export async function replaceRoots(
  db: Db,
  workspaceId: string,
  connectorId: string,
  read: { readId: string; roots: StoredRoot[]; startedAt: Date; ids: () => string },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const row = await lockConnector(tx, workspaceId, connectorId);
    if (row?.rootsReadId !== read.readId) return false;
    await tx
      .delete(notionRoot)
      .where(and(eq(notionRoot.workspaceId, workspaceId), eq(notionRoot.connectorId, connectorId)));
    for (let start = 0; start < read.roots.length; start += ROOTS_PER_INSERT) {
      await tx.insert(notionRoot).values(
        read.roots.slice(start, start + ROOTS_PER_INSERT).map((root) => ({
          id: read.ids(),
          workspaceId,
          connectorId,
          nodeId: root.nodeId,
          kind: root.kind,
          title: root.title,
          createdAt: read.startedAt,
        })),
      );
    }
    await tx
      .update(connector)
      .set({ rootsReadId: null, rootsReadAt: read.startedAt, rootsReadErrorCode: null })
      .where(and(eq(connector.workspaceId, workspaceId), eq(connector.id, connectorId)));
    return true;
  });
}

/** The read `readId` stopped for `errorCode`: the roots stay as the last read that ended left them. */
export async function failRootsRead(
  db: Db,
  workspaceId: string,
  connectorId: string,
  end: { readId: string; errorCode: string },
): Promise<void> {
  await db
    .update(connector)
    .set({ rootsReadId: null, rootsReadErrorCode: end.errorCode })
    .where(
      and(eq(connector.workspaceId, workspaceId), eq(connector.id, connectorId), eq(connector.rootsReadId, end.readId)),
    );
}

/** The connector's roots as the last read that ended found them, in no order. */
export async function storedRoots(db: Db, workspaceId: string, connectorId: string): Promise<StoredRoot[]> {
  return db
    .select({ nodeId: notionRoot.nodeId, kind: notionRoot.kind, title: notionRoot.title })
    .from(notionRoot)
    .where(and(eq(notionRoot.workspaceId, workspaceId), eq(notionRoot.connectorId, connectorId)));
}
