import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { canSeeAllRooms } from "../policy/index.ts";
import { listOwnerOpenings } from "./audit.repo.ts";

// The most recent entries the tab shows; older ones wait for the general audit panel (out of #21).
const LIMIT = 200;

export type AccessLogEntry = { userId: string; ownerName: string; roomId: string; roomName: string; openedAt: Date };

/**
 * The "Access log" tab of "All rooms", in Manage (#21): which Owner opened which Room they were not in, and when, the
 * most recent first, optionally of one Room or one Owner. Only Owners see it, whole; nobody else, not even an admin
 * of a Room.
 */
export async function listAccessLog(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  filter: { roomId?: string | undefined; userId?: string | undefined },
): Promise<Result<AccessLogEntry[], { code: "forbidden" }>> {
  if (!canSeeAllRooms(auth)) return err({ code: "forbidden" });
  const rows = await listOwnerOpenings(deps.db, auth, { ...filter, limit: LIMIT });
  const names = await findPeopleNamesEverInWorkspace(deps.db, auth, [...new Set(rows.map((row) => row.userId))]);
  return ok(
    rows.map((row) => {
      const ownerName = names.get(row.userId);
      // audit_entry points to the Owner's workspace row, which is kept when they leave (ADR-0024).
      if (ownerName === undefined) throw new Error("An entry of the log of audit has no person of the workspace");
      return { ...row, ownerName };
    }),
  );
}
