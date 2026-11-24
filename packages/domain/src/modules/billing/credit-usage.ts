import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { type CreditPeriod, sumCreditUsage } from "./credit-usage.repo.ts";

/**
 * #1340: what the workspace's uses of a period cost in credits (ADR-0151), in all, by day in `timeZone`, by the `top`
 * agents and people that spent the most (#1348: all of them with `top` null) and by source, and what they cost the provider. Ids and sums only: whoever
 * reads it decides who may (Manage → Usage, in the runs module, names the agents and people).
 */
export async function creditUsageOf(
  deps: Pick<Deps, "db">,
  scope: WorkspaceScope,
  query: CreditPeriod & { timeZone: string; top: number | null },
): Promise<Awaited<ReturnType<typeof sumCreditUsage>>> {
  return sumCreditUsage(deps.db, scope, query, query.timeZone, query.top);
}
