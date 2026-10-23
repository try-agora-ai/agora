import type { RunRecord } from "./runs.repo.ts";

/**
 * What the gate decides about a reply ready in the run: it enters the Room, the run holds it back, or the run generates
 * it again because the Room's permissions changed since it began (#305).
 */
export type PostDecision = "release" | "hold" | "redo";

/**
 * The Room Output Gate (#19, item 3): the one place between "reply ready in the run" and "post". Every reply of an
 * agent goes through it, and `postRunReply` is the only writer of one, under the Room's lock.
 *
 * #305, G5: `room` is the Room's version of its permissions read under that lock, and the reply's is the one its own
 * generation began with (G0). A reply generated with another one may hold what the Room no longer allows, or miss what
 * it now does: the run generates it again. The run's version is not the reply's: a redone generation's G0 moves it,
 * and an older reply, posted late, would match it. A run begun before #305 recorded no version and is released as
 * before.
 */
export function checkBeforePost(
  run: RunRecord,
  reply: { text: string; permissionsVersion: number | null },
  room: { permissionsVersion: number },
): PostDecision {
  if (run.permissionsVersion !== null && reply.permissionsVersion !== room.permissionsVersion) return "redo";
  return "release";
}
