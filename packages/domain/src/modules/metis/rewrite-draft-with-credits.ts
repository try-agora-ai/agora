import type { DraftRewriteStyle } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { hasModelCredits } from "../billing/index.ts";
import { rewriteDraft } from "../rooms/index.ts";

/**
 * #1338: the composer's "Write with AI" is an assist billed to the workspace: out of credits with the billing switch
 * on, it is refused before the model is asked, after the Room's own checks (a Room the person cannot see is a 404).
 * Here and not in the rooms module, whose tables the billing module's import: the rooms module does not import billing
 * back, and is handed the check.
 */
export async function rewriteDraftWithCredits(
  deps: Parameters<typeof rewriteDraft>[0] & Pick<Deps, "billing">,
  auth: AuthContext,
  input: { roomId: string; text: string; style: DraftRewriteStyle },
) {
  return rewriteDraft(deps, auth, { ...input, hasCredits: () => hasModelCredits(deps, auth) });
}
