import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { insertToolCall, type ToolCallRecord } from "./runs.repo.ts";

/**
 * #667: records a tool call of a run once it ended, for the steps of its reply: the kind, the Tool and its operation
 * (configuration of the workspace) and how it ended. Never an argument nor anything of the result (ADR-0014).
 */
export async function recordToolCall(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  call: ToolCallRecord,
): Promise<void> {
  const at = deps.clock.now();
  try {
    await insertToolCall(deps.db, auth, { ...call, id: uuidv7(at), at });
  } catch (error) {
    // On purpose: the record only feeds the steps of the reply, so it must never change the run. A database error here
    // would answer "The tool failed." to the model, or break the pause for an approval. Ids and the error's short code
    // only (ADR-0014).
    deps.logger.warn("run tool call not recorded", {
      runId: toPublicId("run", call.runId),
      kind: call.kind,
      ...(call.toolId !== null && { toolId: toPublicId("tool", call.toolId) }),
      ...errorFields(error),
    });
  }
}
