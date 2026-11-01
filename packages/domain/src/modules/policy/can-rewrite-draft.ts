import type { AuthContext } from "../../platform/auth-context.ts";
import { canPostMessage } from "./can-post-message.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * #709 (d): whether the person may have the model rewrite a draft of the Room's message: who may post in it
 * (`canPostMessage`), while the Room is not archived (#439), since only that draft can be sent.
 */
export function canRewriteDraft(actor: AuthContext, facts: RoomAccessFacts & { archived: boolean }): boolean {
  return canPostMessage(actor, facts) && !facts.archived;
}
