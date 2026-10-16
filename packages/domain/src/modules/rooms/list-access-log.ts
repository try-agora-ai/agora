import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { canSeeAllRooms } from "../policy/index.ts";
import { listOwnerOpenings, listOwnersWithOpenings } from "./audit.repo.ts";

// The most recent entries the tab shows; older ones wait for the general audit panel (out of #21).
const LIMIT = 200;

export type AccessLogEntry = { userId: string; ownerName: string; roomId: string; roomName: string; openedAt: Date };

/** The entries asked for, and every Owner the log of the workspace has an entry of, for the filter by Owner. */
export type AccessLog = { entries: AccessLogEntry[]; owners: Array<{ userId: string; name: string }> };

/**
 * The "Access log" tab of "All rooms", in Manage (#21): which Owner opened which Room they were not in, and when, the
 * most recent first, optionally of one Room or one Owner. Only Owners see it, whole; nobody else, not even an admin
 * of a Room.
 */
export async function listAccessLog(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  filter: { roomId?: string | undefined; userId?: string | undefined },
): Promise<Result<AccessLog, { code: "forbidden" }>> {
  if (!canSeeAllRooms(auth)) return err({ code: "forbidden" });
  const rows = await listOwnerOpenings(deps.db, auth, { ...filter, limit: LIMIT });
  // The Owners of the whole log, not of the entries shown: the filter must reach one whose openings are all older.
  const ownerIds = await listOwnersWithOpenings(deps.db, auth);
  const names = await findPeopleNamesEverInWorkspace(deps.db, auth, ownerIds);
  const nameOf = (userId: string) => {
    const name = names.get(userId);
    // audit_entry points to the Owner's workspace row, which is kept when they leave (ADR-0024).
    if (name === undefined) throw new Error("An entry of the log of audit has no person of the workspace");
    return name;
  };
  const owners = ownerIds
    .map((userId) => ({ userId, name: nameOf(userId) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  return ok({ entries: rows.map((row) => ({ ...row, ownerName: nameOf(row.userId) })), owners });
}
