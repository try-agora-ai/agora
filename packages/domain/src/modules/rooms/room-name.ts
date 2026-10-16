import { err, ok, type Result } from "../../platform/result.ts";

const MAX_NAME_LENGTH = 80;

type RoomNameError = { code: "room_name_required" } | { code: "room_name_too_long" };

/** The name a Room is created or renamed with: trimmed, not empty, at most 80 characters. */
export function checkRoomName(raw: string): Result<string, RoomNameError> {
  const name = raw.trim();
  if (name === "") return err({ code: "room_name_required" });
  if (name.length > MAX_NAME_LENGTH) return err({ code: "room_name_too_long" });
  return ok(name);
}
