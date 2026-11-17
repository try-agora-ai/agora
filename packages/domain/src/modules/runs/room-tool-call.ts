import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { AgentToolOutput } from "../../ports/agent-runtime.ts";
import { findPermissionsVersion } from "../rooms/index.ts";
import type { RunToolsInput } from "./tool-gateway.ts";

/**
 * A call of a tool that reads the run's own Room (#986): G0 checked again before it (ADR-0056), a step of the run's
 * limits (ADR-0036), and a log line with the tool, its duration, how much it read and how it ended, never what the
 * model asked nor what it read (ADR-0014).
 */
export function roomToolCall(deps: Pick<Deps, "db" | "logger">, auth: AuthContext, input: RunToolsInput) {
  return async (tool: string, work: () => Promise<{ output: AgentToolOutput; outcome: string }>) => {
    const startedAt = performance.now();
    const checked = async () => {
      const version = await findPermissionsVersion(deps.db, auth, input.roomId);
      if (version === undefined) throw new Error("The Room of a run was not found");
      if (input.permissionsVersion !== null && version !== input.permissionsVersion) {
        input.onPermissionsChanged(version);
        return {
          output: { content: "The Room's permissions changed while you worked: nothing was read.", resultCount: 0 },
          outcome: "permissions_changed",
        };
      }
      return input.step()
        ? work()
        : {
            output: { content: "The run reached its limit: nothing was read.", resultCount: 0 },
            outcome: "limit_reached",
          };
    };
    const { output, outcome } = await checked();
    deps.logger.info("run tool called", {
      runId: toPublicId("run", input.runId),
      tool,
      durationMs: Math.round(performance.now() - startedAt),
      resultCount: output.resultCount,
      outcome,
    });
    return { ...output, recall: true as const };
  };
}
