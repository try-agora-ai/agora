import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

export function canReact(_actor: AuthContext, facts: RoomAccessFacts & { archived: boolean }): boolean {
  return facts.membership?.status === "active" && !facts.archived;
}
