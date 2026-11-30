import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { AgentTool, AgentToolOutput, ToolRequestOutcome } from "../../ports/agent-runtime.ts";
import { requestToolForAgent } from "../library/index.ts";
import type { RunToolsInput } from "./tool-gateway.ts";

/**
 * #1405: the name of the run's request for a Tool. Deferred: declared only once the search names a Tool the agent
 * lacks (`find_operations` loads it), so the run's first call stays as before and only a run the search may tell of a
 * Tool can ask for one.
 */
export const REQUEST_TOOL = "request_tool";

const ANSWERS: Record<Exclude<ToolRequestOutcome, "requested">, string> = {
  pending:
    "A request of yours for this Tool already waits for an Owner: nothing new was asked. Tell who asked, and go on without it.",
  declined: "An Owner declined giving you this Tool: do not ask again. Tell who asked, and go on without it.",
  not_available: "No Tool you may ask for is named so: nothing was asked.",
};

/**
 * #1405: asks the Owners of the workspace for a Tool the search named, with why, on a card in the Room. It gives
 * nothing: only an Owner's acceptance does, from the next run on. Each call is a step of the run (ADR-0036) and reads
 * the Room again (`requestToolForAgent`).
 */
export function requestToolTool(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: RunToolsInput,
  agentToolIds: string[],
): AgentTool {
  const ended = (content: string, outcome: ToolRequestOutcome): AgentToolOutput => ({
    content,
    resultCount: outcome === "requested" ? 1 : 0,
    outcome,
  });
  return {
    name: REQUEST_TOOL,
    description:
      "Ask the Owners of the workspace to give you a Tool that find_operations said is in the workspace but not yours. They decide on a card in the Room; you get it from a later reply, never in this one.",
    parameters: {
      tool: { description: "The Tool's id, exactly as find_operations gave it in parentheses (github_acme)." },
      reason: { description: "Why you need it for what you were asked, in one or two sentences the Room reads." },
    },
    deferred: true,
    async execute(args: Record<string, string>) {
      if (!input.step()) return ended("The run reached its limit: nothing was asked.", "not_available");
      const asked = await requestToolForAgent(deps, auth, {
        roomId: input.roomId,
        agentId: input.agentId,
        runId: input.runId,
        agentToolIds,
        byRoutine: input.byRoutine === true,
        permissionsVersion: input.permissionsVersion,
        toolPrefix: args.tool ?? "",
        reason: args.reason ?? "",
      });
      if (asked.ok) {
        return ended(
          `Asked the Owners for ${asked.value.toolName}: they decide on a card in the Room. You do not have it yet: tell who asked, and go on without it.`,
          "requested",
        );
      }
      if (asked.error.code === "permissions_changed") {
        input.onPermissionsChanged(asked.error.current);
        return ended("The Room's permissions changed while you worked: nothing was asked.", "not_available");
      }
      return ended(ANSWERS[asked.error.code], asked.error.code);
    },
  };
}
