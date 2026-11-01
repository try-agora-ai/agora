import { and, desc, eq, isNull, lt } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { room, roomMember } from "./rooms.schema.ts";

/** ADR-0086: a personal conversation as its owner sees it in their list. `name` is empty until they give a title. */
export type ConversationRow = { id: string; name: string; createdAt: Date };

/**
 * ADR-0086: the caller's own personal conversations, kept (not deleted), the most recent first; only those older than
 * `before` (an id, which orders as the creation, ADR-0013). Read through the caller's active membership, so another
 * person's conversation is never read.
 */
export async function listConversationsOfCaller(
  db: Db | Tx,
  auth: AuthContext,
  page: { before?: string | undefined; limit: number },
): Promise<ConversationRow[]> {
  return db
    .select({ id: room.id, name: room.name, createdAt: room.createdAt })
    .from(roomMember)
    .innerJoin(room, and(eq(room.id, roomMember.roomId), eq(room.workspaceId, roomMember.workspaceId)))
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
        eq(roomMember.status, "active"),
        eq(room.kind, "personal"),
        isNull(room.deletedAt),
        page.before === undefined ? undefined : lt(room.id, page.before),
      ),
    )
    .orderBy(desc(room.id))
    .limit(page.limit);
}

const keptConversation = (auth: AuthContext, conversationId: string) =>
  and(
    inWorkspace(room.workspaceId, auth),
    eq(room.id, conversationId),
    eq(room.kind, "personal"),
    isNull(room.deletedAt),
  );

/** ADR-0086: gives the personal conversation its title; the caller decided under the policy that it may. */
export async function updateConversationTitle(
  tx: Tx,
  auth: AuthContext,
  conversationId: string,
  title: string,
): Promise<ConversationRow | undefined> {
  const [row] = await tx
    .update(room)
    .set({ name: title })
    .where(keptConversation(auth, conversationId))
    .returning({ id: room.id, name: room.name, createdAt: room.createdAt });
  return row;
}

/**
 * ADR-0086 (D3): marks the personal conversation deleted; from then on no read finds it. Its events stay until the
 * separate purge removes them.
 */
export async function markConversationDeleted(
  tx: Tx,
  auth: AuthContext,
  conversationId: string,
  at: Date,
): Promise<boolean> {
  const rows = await tx
    .update(room)
    .set({ deletedAt: at })
    .where(keptConversation(auth, conversationId))
    .returning({ id: room.id });
  return rows.length > 0;
}
