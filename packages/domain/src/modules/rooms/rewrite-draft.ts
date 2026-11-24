import type { DraftRewriteStyle } from "@agora/contracts";
import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAssistantModel } from "../agents/index.ts";
import { canRewriteDraft } from "../policy/index.ts";
import { DRAFT_TTL_SECONDS, draftKey, rewriteKey } from "./draft-rewrites.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";

// #709 (d), ADR-0084: the API's half of a draft's rewrite, for the composer's "Write with AI". Nothing is sent: the
// person takes the rewrite or leaves it.

/** How many rewrites a person asks in a minute, at most. */
const PER_MINUTE = 10;

type RewriteError =
  | RoomNotFound
  | { code: "not_a_member" }
  | { code: "room_archived" }
  | { code: "rate_limited"; retryAfterSeconds: number }
  | { code: "draft_rewrite_unavailable" }
  /** #1338: the workspace is out of credits with the billing switch on. */
  | { code: "out_of_credits" };

/**
 * Who may write in the Room has the workspace's model rewrite a draft of it, in `style`. The draft goes to Valkey for
 * two minutes under a new id, the Run Worker rewrites it there, and the rewrite comes back; neither stays nor is logged.
 */
export async function rewriteDraft(
  deps: Pick<Deps, "db" | "logger" | "redis" | "clock" | "modelProviders" | "draftRewriter">,
  auth: AuthContext,
  input: {
    roomId: string;
    text: string;
    style: DraftRewriteStyle;
    /**
     * #1338: whether the workspace may still spend on the model, asked once the Room is known to be visible (a Room
     * the person cannot see answers 404 first). The billing module's, handed in: this module does not import it.
     */
    hasCredits?: () => Promise<boolean>;
  },
): Promise<Result<{ text: string }, RewriteError>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  if (!canRewriteDraft(auth, access.value)) {
    return err(access.value.archived ? { code: "room_archived" } : { code: "not_a_member" });
  }
  const hits = await deps.redis.countInWindow(`draft-rewrite-limit:${auth.workspaceId}:${auth.userId}`, 60);
  if (hits.count > PER_MINUTE) return err({ code: "rate_limited", retryAfterSeconds: hits.secondsLeft });
  const ids = { roomId: toPublicId("room", input.roomId), style: input.style };
  const model = await findAssistantModel(deps, auth);
  if (model === undefined) {
    deps.logger.info("draft rewrite", { ...ids, outcome: "no_model" });
    return err({ code: "draft_rewrite_unavailable" });
  }
  if (input.hasCredits !== undefined && !(await input.hasCredits())) {
    deps.logger.info("draft rewrite", { ...ids, outcome: "out_of_credits" });
    return err({ code: "out_of_credits" });
  }
  const ask = {
    workspaceId: auth.workspaceId,
    roomId: input.roomId,
    userId: auth.userId,
    requestId: uuidv7(deps.clock.now()),
  };
  const draft = JSON.stringify({ text: input.text, style: input.style, model });
  await deps.redis.putExpiring(draftKey(ask), draft, DRAFT_TTL_SECONDS);
  // The mark the Run Worker writes the rewrite over, there only while the API waits (`writeDraftRewrite`).
  await deps.redis.putExpiring(rewriteKey(ask), "", DRAFT_TTL_SECONDS);
  const answered = await deps.draftRewriter.rewrite(ask);
  const taken = await deps.redis.take(rewriteKey(ask));
  // A draft the Run Worker never took leaves now, not when its time runs out.
  await deps.redis.take(draftKey(ask));
  const text = taken === "" ? null : taken;
  const outcome = text !== null ? "rewritten" : answered ? "unavailable" : "worker_unavailable";
  deps.logger.info("draft rewrite", { ...ids, outcome });
  return text === null ? err({ code: "draft_rewrite_unavailable" }) : ok({ text });
}
