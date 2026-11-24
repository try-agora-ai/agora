import { fromPublicId } from "@agora/contracts";
import { type Deps, runUsageProfile } from "@agora/domain";

// #1321 (ADR-0148): the operator reads the "typical Run" of one workspace, by model, from its usage events:
// `bun run ops:usage <workspace_…> [since]` here, `node dist/usage-profile.mjs <workspace_…> [since]` in the API's
// container. Counts only: no content, no person.

export const USAGE = [
  "Usage: usage-profile <workspace_…> [since]",
  "  by model, the Runs, the calls and each call's average of input, cache read, cache written, output and reasoning",
  "  tokens of the workspace's Runs since <since> (an ISO date, the last 30 days by default)",
].join("\n");

const DAY_MS = 86_400_000;

/** Runs the command and says what to print and whether it worked; nothing is printed here. */
export async function runUsageProfileCommand(
  deps: Pick<Deps, "db" | "clock">,
  args: string[],
): Promise<{ ok: boolean; output: string }> {
  const [publicId = "", sinceText, ...rest] = args;
  const workspaceId = fromPublicId("workspace", publicId);
  const since = sinceText === undefined ? new Date(deps.clock.now().getTime() - 30 * DAY_MS) : new Date(sinceText);
  if (!workspaceId || rest.length > 0 || Number.isNaN(since.getTime())) return { ok: false, output: USAGE };
  const rows = await runUsageProfile(deps, { workspaceId }, { since });
  const header =
    "model\truns\tcalls\tunknown_calls\tavg_input\tavg_cache_read\tavg_cache_write\tavg_output\tavg_reasoning";
  const lines = rows.map((row) =>
    [
      row.model,
      row.runs,
      row.calls,
      row.unknownCalls,
      row.avgInputTokens,
      row.avgCacheReadTokens,
      row.avgCacheWriteTokens,
      row.avgOutputTokens,
      row.avgReasoningTokens,
    ].join("\t"),
  );
  return { ok: true, output: [header, ...lines].join("\n") };
}
