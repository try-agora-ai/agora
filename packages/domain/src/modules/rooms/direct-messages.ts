import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole, findPeopleNamesEverInWorkspace, holdActiveRole, listPeople } from "../identity/index.ts";
import { canJoin, canStartDirectMessage } from "../policy/index.ts";
import {
  type DirectMessageRow,
  directKeyOf,
  findDirectMessage,
  insertDirectMessage,
  listDirectMessagesOfCaller,
  otherOfDirectKey,
} from "./direct-messages.repo.ts";
import { insertMember } from "./rooms.repo.ts";

/**
 * ADR-0135: a direct message as one of its two people sees it: `with` is the other one. Its messages, its log and its
 * live stream are a Room's, read and written by the Room's routes under the same policy.
 */
export type DirectMessageView = {
  id: string;
  with: { id: string; name: string };
  lastActivityAt: Date;
  unread: number;
};

export type OpenDirectMessageRefusal =
  | { code: "cannot_message_yourself" }
  // The person is not of the caller's workspace, or no longer: the same answer as for one who does not exist.
  | { code: "person_not_found" }
  // The caller was removed from the workspace while the request ran.
  | { code: "not_in_workspace" };

/** A person of the workspace entering a direct message as canJoin reads them: not in it, and no grants needed. */
const entering = (auth: AuthContext, role: WorkspaceRole | null) => ({
  workspaceId: role === null ? null : auth.workspaceId,
  membership: null,
  access: { role: role ?? auth.role, grantedCollectionIds: [] },
});

/**
 * ADR-0135: writes the direct message of the pair and puts its two people in it as plain members, each under canJoin
 * (#14); `undefined` when the workspace already had it, which the unique pair decides, two openings at once too.
 */
async function createIn(
  tx: Tx,
  auth: AuthContext,
  now: Date,
  other: { userId: string; role: WorkspaceRole },
): Promise<string | undefined> {
  const id = await insertDirectMessage(tx, auth, {
    id: uuidv7(now),
    createdAt: now,
    directKey: directKeyOf(auth.userId, other.userId),
  });
  if (id === undefined) return undefined;
  for (const person of [
    { userId: auth.userId, role: auth.role },
    { userId: other.userId, role: other.role },
  ]) {
    // Both were read as active members under the workspace hold; a refusal here is a bug, and rolls everything back.
    const entry = canJoin(entering(auth, person.role), { workspaceId: auth.workspaceId, entryRequirement: [] });
    if (!entry.allowed) throw new Error(`a person of a new direct message cannot enter it: ${entry.reason}`);
    await insertMember(tx, auth, {
      id: uuidv7(now),
      roomId: id,
      userId: person.userId,
      role: "member",
      status: "active",
      createdAt: now,
    });
  }
  return id;
}

/**
 * ADR-0135: opens the caller's direct message with another person of the workspace: the one they already have, from
 * either side, or a new one. Both are read as active members while the workspace row is held (ADR-0026), so a removal
 * finishes first or waits. Never with oneself: the personal chat is the place to talk alone.
 */
export async function openDirectMessage(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { userId: string },
): Promise<Result<{ directMessage: DirectMessageView; created: boolean }, OpenDirectMessageRefusal>> {
  const now = deps.clock.now();
  const opened = await deps.db.transaction(
    async (tx): Promise<Result<{ id: string; createdAt: Date; created: boolean }, OpenDirectMessageRefusal>> => {
      if ((await holdActiveRole(tx, auth, auth.userId)) === null) return err({ code: "not_in_workspace" });
      const otherRole = await findActiveRole(tx, auth, input.userId);
      const decision = canStartDirectMessage(auth, {
        userId: input.userId,
        workspaceId: otherRole === null ? null : auth.workspaceId,
      });
      if (decision === "self") return err({ code: "cannot_message_yourself" });
      if (decision === "not_found" || otherRole === null) return err({ code: "person_not_found" });
      const created = await createIn(tx, auth, now, { userId: input.userId, role: otherRole });
      if (created !== undefined) return ok({ id: created, createdAt: now, created: true });
      const found = await findDirectMessage(tx, auth, directKeyOf(auth.userId, input.userId));
      if (!found) throw new Error("the direct message of the pair was neither written nor found");
      return ok({ ...found, created: false });
    },
  );
  if (!opened.ok) return opened;
  // ADR-0014: ids only.
  deps.logger.info(opened.value.created ? "direct message created" : "direct message found", {
    roomId: toPublicId("room", opened.value.id),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    userId: toPublicId("user", auth.userId),
  });
  const [row] = await listDirectMessagesOfCaller(deps.db, auth, opened.value.id);
  const directMessage = row
    ? (await withNames(deps, auth, [row]))[0]
    : // Not in the caller's list: they hold no active place in it (ADR-0024 keeps a removed one's history).
      undefined;
  if (!directMessage) return err({ code: "person_not_found" });
  return ok({ directMessage, created: opened.value.created });
}

async function withNames(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  rows: DirectMessageRow[],
): Promise<DirectMessageView[]> {
  const others = rows.map((row) => otherOfDirectKey(row.directKey, auth.userId));
  // Someone who left the workspace keeps their name in what they wrote (ADR-0024).
  const names = await findPeopleNamesEverInWorkspace(deps.db, auth, [...new Set(others)]);
  return rows.map((row, i) => {
    const otherId = others[i] ?? "";
    return {
      id: row.id,
      with: { id: otherId, name: names.get(otherId) ?? "" },
      lastActivityAt: row.lastActivityAt,
      unread: row.unread,
    };
  });
}

/** ADR-0135: the caller's direct messages, the most recent activity first, each with what the other wrote unread. */
export async function listDirectMessages(deps: Pick<Deps, "db">, auth: AuthContext): Promise<DirectMessageView[]> {
  return withNames(deps, auth, await listDirectMessagesOfCaller(deps.db, auth));
}

/**
 * ADR-0135: whom the caller may open a direct message with: every other active person of their workspace, by name.
 * Only the id and the name, which any member already sees in a Room; never the email, which only People shows.
 */
export async function listPeopleToMessage(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Array<{ id: string; name: string }>> {
  return (await listPeople(deps.db, auth))
    .filter((person) => canStartDirectMessage(auth, { userId: person.id, workspaceId: auth.workspaceId }) === "allowed")
    .map((person) => ({ id: person.id, name: person.name }));
}

/**
 * ADR-0135: one direct message of the caller, by its id, also one their list leaves out (the other's, still empty):
 * what Work reads to know the Room it opened is a direct message. Anyone else, an Owner included, and a Room that is not
 * a direct message, read as one that does not exist.
 */
export async function getDirectMessage(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<DirectMessageView, { code: "direct_message_not_found" }>> {
  const [row] = await listDirectMessagesOfCaller(deps.db, auth, roomId);
  const [view] = row ? await withNames(deps, auth, [row]) : [];
  return view ? ok(view) : err({ code: "direct_message_not_found" });
}
