import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveMembership } from "../identity/index.ts";
import { canChangeConversation, canReadConversation } from "../policy/index.ts";
import {
  type ConversationRow,
  listConversationsOfCaller,
  markConversationDeleted,
  updateConversationTitle,
} from "./conversations.repo.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { insertMember, insertRoom } from "./rooms.repo.ts";

/**
 * ADR-0086: a conversation of the personal chat as its owner sees it. `title` is `null` until they give one. Its
 * messages and its log are a Room's, read and written by the Room's routes under the same policy.
 */
export type ConversationView = { id: string; title: string | null; createdAt: Date };

export type ConversationNotFound = { code: "conversation_not_found" };

type TitleError = { code: "conversation_title_required" } | { code: "conversation_title_too_long" };

const MAX_TITLE_LENGTH = 80;

/** How many conversations one page of the list brings, at most. */
export const CONVERSATION_PAGE_MAX = 50;

const toView = (row: ConversationRow): ConversationView => ({
  id: row.id,
  title: row.name === "" ? null : row.name,
  createdAt: row.createdAt,
});

/** The title a conversation is given: trimmed, not empty, at most 80 characters, as a Room's name. */
function checkTitle(raw: string): Result<string, TitleError> {
  const title = raw.trim();
  if (title === "") return err({ code: "conversation_title_required" });
  if (title.length > MAX_TITLE_LENGTH) return err({ code: "conversation_title_too_long" });
  return ok(title);
}

/** ADR-0014: ids only; the title is the person's content and stays out. */
function logConversation(deps: Pick<Deps, "logger">, auth: AuthContext, message: string, conversationId: string) {
  deps.logger.info(message, {
    roomId: toPublicId("room", conversationId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    userId: toPublicId("user", auth.userId),
  });
}

/**
 * ADR-0086: any person of the workspace starts a conversation of their personal chat, of which they are the one
 * member, as a plain member: no admin powers of a Room. That they are still in the workspace is read in the same
 * transaction, holding the workspace row (ADR-0026), as when creating a Room.
 */
export async function createConversation(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { title?: string | undefined },
): Promise<Result<ConversationView, TitleError | { code: "not_in_workspace" }>> {
  let title = "";
  if (input.title !== undefined) {
    const checked = checkTitle(input.title);
    if (!checked.ok) return checked;
    title = checked.value;
  }
  const now = deps.clock.now();
  const created = await deps.db.transaction(
    async (tx): Promise<Result<ConversationRow, { code: "not_in_workspace" }>> => {
      if (!(await holdActiveMembership(tx, auth, auth.userId))) return err({ code: "not_in_workspace" });
      const row = await insertRoom(tx, auth, { id: uuidv7(now), name: title, createdAt: now, kind: "personal" });
      await insertMember(tx, auth, {
        id: uuidv7(now),
        roomId: row.id,
        userId: auth.userId,
        role: "member",
        status: "active",
        createdAt: now,
      });
      return ok(row);
    },
  );
  if (!created.ok) return created;
  logConversation(deps, auth, "conversation created", created.value.id);
  return ok(toView(created.value));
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
  const { room, lastSeq } = access.value;
  return ok({ ...toView(room), lastSeq });
}

/** ADR-0086: the owner gives the conversation a title. */
export async function renameConversation(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { conversationId: string; title: string },
): Promise<Result<ConversationView, ConversationNotFound | TitleError>> {
  const checked = checkTitle(input.title);
  if (!checked.ok) return checked;
  const renamed = await deps.db.transaction(async (tx) => {
    const access = await requireRoomAccess(
      { db: tx, logger: deps.logger },
      auth,
      input.conversationId,
      canChangeConversation,
    );
    if (!access.ok) return undefined;
    return updateConversationTitle(tx, auth, input.conversationId, checked.value);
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
  deps: Pick<Deps, "db" | "clock" | "logger">,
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
    return markConversationDeleted(tx, auth, input.conversationId, deps.clock.now());
  });
  if (!deleted) return err({ code: "conversation_not_found" });
  logConversation(deps, auth, "conversation deleted", input.conversationId);
  return ok(undefined);
}
