import { checkCreditBalances, expireDueCredits, holdOverduePlans } from "@agora/domain";
import { recordCreditEntries, recordPlanTransition } from "@agora/telemetry";

type CreditSweepDeps = Parameters<typeof expireDueCredits>[0] &
  Parameters<typeof holdOverduePlans>[0] &
  Parameters<typeof checkCreditBalances>[0];

/**
 * #1318 (ADR-0146): what is left of a grant past its expiry leaves the balance within the hour (a movement on the
 * workspace expires it at once), and each balance is checked against the sum of its ledger once per UTC day, at the
 * first sweep of the day, so a worker restarted more often than daily still checks. ADR-0152: a plan past due for
 * longer than its grace is held. #1383: it runs soon after each start too, so each step is safe to repeat: an expired
 * grant has nothing left to expire and a held plan is no longer past due.
 */
export function createCreditSweep(deps: CreditSweepDeps, options: { graceMs: number }): () => Promise<void> {
  let checkedOn: string | undefined;
  return async () => {
    const started = performance.now();
    const expired = await expireDueCredits(deps);
    recordCreditEntries(expired.entries);
    const held = await holdOverduePlans(deps, { graceMs: options.graceMs });
    for (const change of held.statusChanges) recordPlanTransition("system", change.to);
    const today = deps.clock.now().toISOString().slice(0, 10);
    const checked = checkedOn === today ? undefined : await checkCreditBalances(deps);
    if (checked) checkedOn = today;
    // #1383: one line per sweep, with counts only, so a sweep that never runs is seen by its absence.
    deps.logger.info("credit sweep ran", {
      expiredWorkspaces: expired.workspaces,
      heldPlans: held.statusChanges.length,
      checkedBalances: checked?.checked ?? null,
      durationMs: Math.round(performance.now() - started),
    });
  };
}
