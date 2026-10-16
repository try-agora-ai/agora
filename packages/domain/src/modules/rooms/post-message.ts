import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, type Result } from "../../platform/result.ts";
import { canPostMessage } from "../policy/index.ts";
import { appendEvent } from "./append-event.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";
import type { RoomEvent } from "./room-event.ts";

const MAX_TEXT_LENGTH = 20_000;

type PostMessageError =
  | RoomNotFound
  | { code: "not_a_member" }
  | { code: "message_text_required" }
  | { code: "message_text_too_long" };

/**
 * An active member writes a message in the Room. An Owner who reads it without being a member sees it but does not
 * write: `not_a_member`, until they join (#21); anyone else who cannot read it gets `room_not_found`. `eventId` comes from the client: a retry with the same one
 * returns the stored message (`resent: true`) instead of writing it twice.
 */
export async function postMessage(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; text: string },
): Promise<Result<{ event: RoomEvent; resent: boolean }, PostMessageError>> {
  const text = input.text.trim();
  if (text === "") return err({ code: "message_text_required" });
  if (text.length > MAX_TEXT_LENGTH) return err({ code: "message_text_too_long" });

  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  if (!canPostMessage(auth, access.value)) {
    // The source of the log of refused writes (#21): ids only.
    deps.logger.info("room write refused", {
      reason: "not_a_member",
      roomId: toPublicId("room", input.roomId),
      userId: toPublicId("user", auth.userId),
    });
    return err({ code: "not_a_member" });
  }
  return appendEvent(deps, auth, {
    roomId: input.roomId,
    eventId: input.eventId,
    type: "message.posted",
    author: { type: "user", id: auth.userId },
    payload: { text },
  });
}
