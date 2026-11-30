import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveMembership } from "../identity/index.ts";
import { canChangeConversation, canJoin, canReadConversation, type JoinPerson } from "../policy/index.ts";
import { clearConversationReplyBuffers } from "./conversation-reply-buffer.ts";
import {
  type ConversationRow,
  listConversationsOfCaller,
  lockConversationsOfCaller,
  markConversationDeleted,
  updateConversationTitle,
} from "./conversations.repo.ts";
import { conversationTalkRefused, type WithConversationTalk } from "./owner-opening.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { insertMember, insertRoom } from "./rooms.repo.ts";

/**
 * ADR-0086: a conversation of the personal chat as its owner sees it. `title` is `null` until they give one. Its
 * messages and its log are a Room's, read and written by the Room's routes under the same policy.
 */
export type ConversationView = {
  id: string;
  title: string | null;
  createdAt: Date;
  /** ADR-0169: the catalog agent the conversation was opened with, who answers it; `null` with Metis. */
  agentId: string | null;
};

export type ConversationNotFound = { code: "conversation_not_found" };

/** How many conversations one page of the list brings, at most. */
const CONVERSATION_PAGE_MAX = 50;

/** The owner of a conversation as canJoin reads them: of the workspace if found in it, not in the Room, and no grants. */
export const ownerAsEntering = (auth: AuthContext, inWorkspace: boolean): JoinPerson => ({
  workspaceId: inWorkspace ? auth.workspaceId : null,
  membership: null,
  access: { role: auth.role, grantedCollectionIds: [] },
});

const toView = (row: ConversationRow): ConversationView => ({
  id: row.id,
  title: row.name === "" ? null : row.name,
  createdAt: row.createdAt,
  agentId: row.agentId,
});

/** ADR-0014: ids only; the title is the person's content and stays out. */
function logConversation(deps: Pick<Deps, "logger">, auth: AuthContext, message: string, conversationId: string) {
  deps.logger.info(message, {
    roomId: toPublicId("room", conversationId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    userId: toPublicId("user", auth.userId),
  });
}

/**
 * ADR-0086, #798: the same entry for a new conversation and a return. Creation has no prior participation; return
 * keeps the removed ones (ADR-0024). Hold the workspace before creating or entering the conversation (ADR-0026).
 */
async function enterConversationIn(
  tx: Tx,
  auth: AuthContext,
  now: Date,
  conversation: () => Promise<ConversationRow>,
): Promise<Result<ConversationRow, { code: "not_in_workspace" }>> {
  const entry = canJoin(ownerAsEntering(auth, await holdActiveMembership(tx, auth, auth.userId)), {
    workspaceId: auth.workspaceId,
    entryRequirement: [],
  });
  if (!entry.allowed) return err({ code: "not_in_workspace" });
  const row = await conversation();
  await insertMember(tx, auth, {
    id: uuidv7(now),
    roomId: row.id,
    userId: auth.userId,
    role: "member",
    status: "active",
    createdAt: now,
  });
  return ok(row);
}

/**
 * ADR-0086: any person of the workspace starts a conversation of their personal chat, of which they are the one
 * member, as a plain member: no admin powers of a Room. That they are still in the workspace is read in the same
 * transaction, holding the workspace row (ADR-0026), as when creating a Room. The title, when given, comes checked
 * by the contract (`ConversationTitle`: trimmed, 1 to 80 characters). ADR-0169: with `agentId`, the conversation is
 * with that catalog agent; whoever calls with one has decided that the caller talks to it (`startConversation`, in
 * the Library, which keeps the agents' audiences).
 */
export async function createConversation(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { title?: string | undefined; agentId?: string | undefined },
): Promise<Result<ConversationView, { code: "not_in_workspace" }>> {
  const now = deps.clock.now();
  const created = await deps.db.transaction((tx) =>
    enterConversationIn(tx, auth, now, () =>
      insertRoom(tx, auth, {
        id: uuidv7(now),
        name: input.title ?? "",
        createdAt: now,
        kind: "personal",
        ...(input.agentId !== undefined && { agentId: input.agentId }),
      }),
    ),
  );
  if (!created.ok) return created;
  logConversation(deps, auth, "conversation created", created.value.id);
  return ok(toView(created.value));
}

/**
 * #798: accepting an invite back restores the person's kept conversations in the acceptance's transaction. Their
 * removed participations stay as history (ADR-0024); each return writes a new one, as creation does, under canJoin.
 * `auth` is the person whose workspace membership the acceptance just wrote, under the workspace's lock.
 */
export async function restoreConversationsIn(tx: Tx, deps: Pick<Deps, "clock">, auth: AuthContext): Promise<void> {
  for (const row of await lockConversationsOfCaller(tx, auth)) {
    const entered = await enterConversationIn(tx, auth, deps.clock.now(), async () => row);
    // The acceptance must roll back too; the shared entry owns the refusal.
    if (!entered.ok) throw entered.error;
  }
}

/**
 * ADR-0086: the caller's own conversations, the most recent first, a page at a time; `next` is the cursor of the
 * following page, absent on the last one.
 */
export async function listConversations(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  page: { before?: string | undefined; limit: number },
): Promise<{ conversations: ConversationView[]; next?: string }> {
  const limit = Math.min(page.limit, CONVERSATION_PAGE_MAX);
  // One more than the page says whether another follows.
  const rows = await listConversationsOfCaller(deps.db, auth, { before: page.before, limit: limit + 1 });
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  return {
    conversations: shown.map(toView),
    ...(rows.length > limit && last ? { next: last.id } : {}),
  };
}

/**
 * ADR-0086: one conversation, for its owner only; to anyone else, an Owner of the workspace included, it reads as one
 * that does not exist. `lastSeq` is its log's, as a Room's, for reading its events after it.
 */
export async function getConversation(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  conversationId: string,
): Promise<Result<ConversationView & { lastSeq: number }, ConversationNotFound>> {
  const access = await requireRoomAccess(deps, auth, conversationId, canReadConversation);
  if (!access.ok) return err({ code: "conversation_not_found" });
  const { room, lastSeq, conversationAgentId } = access.value;
  return ok({ ...toView({ ...room, agentId: conversationAgentId ?? null }), lastSeq });
}

/**
 * ADR-0086: the owner gives the conversation a title, checked by the contract as when creating it. ADR-0169: a
 * conversation with an agent, while they talk to the agent. Deleting it stays theirs whatever the audience.
 */
export async function renameConversation(
  deps: Pick<Deps, "db" | "logger"> & WithConversationTalk,
  auth: AuthContext,
  input: { conversationId: string; title: string },
): Promise<Result<ConversationView, ConversationNotFound>> {
  const renamed = await deps.db.transaction(async (tx) => {
    const access = await requireRoomAccess(
      { db: tx, logger: deps.logger },
      auth,
      input.conversationId,
      canChangeConversation,
    );
    if (!access.ok || (await conversationTalkRefused({ ...deps, db: tx }, auth, access.value))) return undefined;
    return updateConversationTitle(tx, auth, input.conversationId, input.title);
  });
  if (!renamed) return err({ code: "conversation_not_found" });
  logConversation(deps, auth, "conversation renamed", renamed.id);
  return ok(toView(renamed));
}

/**
 * ADR-0086 (D3): the owner deletes the conversation. It leaves every read at once, theirs too; its events stay until
 * the separate purge removes them. Deleting it twice answers as for one that does not exist.
 */
export async function deleteConversation(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { conversationId: string },
): Promise<Result<void, ConversationNotFound>> {
  const deleted = await deps.db.transaction(async (tx) => {
    const access = await requireRoomAccess(
      { db: tx, logger: deps.logger },
      auth,
      input.conversationId,
      canChangeConversation,
    );
    if (!access.ok) return false;
    await markConversationDeleted(tx, auth, input.conversationId, deps.clock.now());
    return true;
  });
  if (!deleted) return err({ code: "conversation_not_found" });
  await clearConversationReplyBuffers(deps, auth, input.conversationId);
  logConversation(deps, auth, "conversation deleted", input.conversationId);
  return ok(undefined);
}
