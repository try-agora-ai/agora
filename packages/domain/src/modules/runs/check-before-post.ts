import type { RunRecord } from "./runs.repo.ts";

/**
 * Why the gate has the run generate its reply again (#305, #308): the Room's permissions are no longer the version the
 * reply was generated with, or the reply cites a document outside the slices the Room has now.
 */
export type RedoReason = "permissions_changed" | "citation_outside_room";

/**
 * What the gate decides about a reply ready in the run: it enters the Room, the run generates it again and says why
 * (#305, #308), or the run holds it back, a reply citing outside the Room in a run its workflow cannot redo.
 */
export type PostDecision =
  | { decision: "release" }
  | { decision: "redo"; reason: RedoReason }
  | { decision: "hold"; reason: "citation_outside_room" };

/**
 * The Room Output Gate (#19, item 3): the one place between "reply ready in the run" and "post". Every reply of an
 * agent goes through it, and `postRunReply` is the only writer of one, under the Room's lock.
 *
 * #305, G5: `room.permissionsVersion` is the Room's version of its permissions read under that lock, and the reply's is
 * the one its own generation began with (G0). A reply generated with another one may hold what the Room no longer
 * allows, or miss what it now does: the run generates it again. The run's version is not the reply's: a redone
 * generation's G0 moves it, and an older reply, posted late, would match it. A run begun before #305 recorded no
 * version and is not compared.
 *
 * #308, G4: `room.citedOutside` counts the documents the reply cites that none of the Room's slices covers now, read
 * under the same lock. Taking an item out of a Collection does not move the version (ADR-0053), so a reply passing G5
 * may still cite what the Room no longer reaches: the run generates it again. A changed version ranks first: the
 * citations were checked against slices of a version the reply was not generated with. A run begun before #305 has a
 * workflow that cannot redo, so its reply is held.
 */
export function checkBeforePost(
  run: RunRecord,
  reply: { text: string; permissionsVersion: number | null },
  room: { permissionsVersion: number; citedOutside: number },
): PostDecision {
  const versioned = run.permissionsVersion !== null;
  if (versioned && reply.permissionsVersion !== room.permissionsVersion) {
    return { decision: "redo", reason: "permissions_changed" };
  }
  if (room.citedOutside > 0) {
    return versioned
      ? { decision: "redo", reason: "citation_outside_room" }
      : { decision: "hold", reason: "citation_outside_room" };
  }
  return { decision: "release" };
}
