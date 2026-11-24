import type { DraftRewriteStyle } from "@agora/contracts";
import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err } from "../../platform/result.ts";
import { hasModelCredits } from "../billing/index.ts";
import { rewriteDraft } from "../rooms/index.ts";

/**
 * #1338: the composer's "Write with AI" is an assist billed to the workspace: out of credits with the billing switch
 * on, it is refused before the model is asked, whatever the Room, so the answer tells nothing of it. Here and not in
 * the rooms module, whose tables the billing module's import: the rooms module does not import billing back.
 */
export async function rewriteDraftWithCredits(
  deps: Parameters<typeof rewriteDraft>[0] & Pick<Deps, "billing">,
  auth: AuthContext,
  input: { roomId: string; text: string; style: DraftRewriteStyle },
) {
  if (!(await hasModelCredits(deps, auth))) {
    deps.logger.info("draft rewrite", { roomId: toPublicId("room", input.roomId), outcome: "out_of_credits" });
    return err({ code: "out_of_credits" } as const);
  }
  return rewriteDraft(deps, auth, input);
}
