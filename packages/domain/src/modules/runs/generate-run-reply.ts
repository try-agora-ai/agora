import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import type { AgentReply, AgentRuntime } from "../../ports/agent-runtime.ts";
import { buildRunContext } from "./run-context.ts";

/**
 * The agent's reply for a run (#18): its context sent to the model through the agent runtime. It writes nothing:
 * a retry generates again, and whoever posts the reply does it once (#19). `signal` stops the call.
 */
export async function generateRunReply(
  deps: Pick<Deps, "db" | "logger"> & { agentRuntime: AgentRuntime },
  auth: AuthContext,
  input: { runId: string; contextTokens: number; signal: AbortSignal },
): Promise<Result<AgentReply, { code: "run_not_found" }>> {
  const context = await buildRunContext(deps, auth, input);
  if (!context.ok) return context;
  const reply = await deps.agentRuntime.reply({ ...context.value, signal: input.signal });
  // ADR-0014: ids, model and usage; never the context nor the reply.
  deps.logger.info("run reply generated", {
    runId: toPublicId("run", input.runId),
    model: context.value.model,
    messages: context.value.messages.length,
    ...reply.usage,
  });
  return ok(reply);
}
