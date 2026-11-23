import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findPeopleNames } from "../identity/index.ts";
import { canJoinCall } from "../policy/index.ts";
import { type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { callRoomName } from "./call-room.ts";
import { findActiveCallOfRoom } from "./calls.repo.ts";

/** How long a join token admits: only to connect, so a few minutes; who is in keeps their place after it expires. */
const JOIN_TOKEN_TTL_SECONDS = 300;

type JoinCallError = RoomNotFound | { code: "no_active_call" } | { code: "calls_unavailable" };

/**
 * #1214 (ADR-0138): an active member of the Room gets into its call inside the Room: where to connect and a short
 * token for the call's room, as their own `user_…`. Whoever is not an active member gets the same answer as for a Room
 * that does not exist. A call in an external meeting has no room to enter.
 */
export async function joinCall(
  deps: Pick<Deps, "db" | "logger" | "callMedia">,
  auth: AuthContext,
  input: { roomId: string },
): Promise<Result<{ callId: string; url: string; token: string; room: string; userId: string }, JoinCallError>> {
  const media = deps.callMedia;
  if (media === undefined) return err({ code: "calls_unavailable" });
  const access = await requireRoomAccess(deps, auth, input.roomId, canJoinCall);
  if (!access.ok) return access;
  const found = await findActiveCallOfRoom(deps.db, auth, input.roomId);
  if (found?.platform !== "livekit") return err({ code: "no_active_call" });
  const names = await findPeopleNames(deps.db, auth, [auth.userId]);
  const room = callRoomName(found.id);
  const token = await media.joinToken({
    room,
    identity: toPublicId("user", auth.userId),
    name: names.get(auth.userId) ?? "Member",
    kind: "person",
    ttlSeconds: JOIN_TOKEN_TTL_SECONDS,
  });
  deps.logger.info("call join token issued", {
    callId: toPublicId("call", found.id),
    userId: toPublicId("user", auth.userId),
  });
  return ok({ callId: found.id, url: media.url, token, room, userId: auth.userId });
}
