import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { holdWorkspaceRow } from "../identity/index.ts";
import {
  dangerouslyListCreditWorkspaces,
  dangerouslyListWorkspacesWithDueGrants,
  type GrantView,
  listCreditGrants,
  readCreditBalance,
  sumCreditEntries,
} from "./billing.repo.ts";
import { type CreditEntryCounts, expireCredits } from "./credit-ledger.ts";

export type CreditBalance = {
  availableMillicredits: number;
  reservedMillicredits: number;
  /** In the order credits are spent (ADR-0146). */
  grants: GrantView[];
};

/** The workspace's balance and its grants, zero and none before its first grant; `null` when there is no workspace. */
export async function findCreditBalance(deps: Pick<Deps, "db">, scope: WorkspaceScope): Promise<CreditBalance | null> {
  return deps.db.transaction(
    async (tx) => {
      if (!(await holdWorkspaceRow(tx, scope))) return null;
      const balance = await readCreditBalance(tx, scope);
      const grants = await listCreditGrants(tx, scope);
      return {
        availableMillicredits: balance?.availableMillicredits ?? 0,
        reservedMillicredits: balance?.reservedMillicredits ?? 0,
        grants,
      };
    },
    { isolationLevel: "repeatable read" },
  );
}

/**
 * ADR-0146: the expiry sweep, run by the run worker. Each workspace with a grant past its expiry is expired within its
 * own scope and transaction; a movement that runs first expires it as well, so the sweep only keeps the balance honest
 * for a workspace that is not moving.
 */
export async function expireDueCredits(
  deps: Pick<Deps, "db" | "clock" | "logger">,
): Promise<{ workspaces: number; entries: CreditEntryCounts }> {
  const workspaceIds = await dangerouslyListWorkspacesWithDueGrants(deps.db, deps.clock.now());
  let expired = 0;
  for (const workspaceId of workspaceIds) {
    const result = await expireCredits(deps, { workspaceId });
    if (result.ok) expired += result.value.entries.expire ?? 0;
  }
  return { workspaces: workspaceIds.length, entries: expired > 0 ? { expire: expired } : {} };
}

const PAGE = 500;

/**
 * ADR-0146: the nightly check that each workspace's balance equals its ledger's sum. A divergence is an error line,
 * the source of the alert, with ids and amounts only. Each workspace is read in one snapshot, so a movement committed
 * between the two reads is not a false alarm.
 */
export async function checkCreditBalances(
  deps: Pick<Deps, "db" | "logger">,
): Promise<{ checked: number; diverged: number }> {
  let checked = 0;
  let diverged = 0;
  let after: string | undefined;
  for (;;) {
    const page = await dangerouslyListCreditWorkspaces(deps.db, after, PAGE);
    for (const workspaceId of page) {
      const scope = { workspaceId };
      const { projected, ledger } = await deps.db.transaction(
        async (tx) => ({ projected: await readCreditBalance(tx, scope), ledger: await sumCreditEntries(tx, scope) }),
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
      checked += 1;
      if (
        projected?.availableMillicredits !== ledger.availableMillicredits ||
        projected.reservedMillicredits !== ledger.reservedMillicredits
      ) {
        diverged += 1;
        deps.logger.error("credit balance diverged", {
          workspaceId,
          projectedAvailableMillicredits: projected?.availableMillicredits ?? null,
          ledgerAvailableMillicredits: ledger.availableMillicredits,
          projectedReservedMillicredits: projected?.reservedMillicredits ?? null,
          ledgerReservedMillicredits: ledger.reservedMillicredits,
        });
      }
    }
    if (page.length < PAGE) break;
    after = page.at(-1);
  }
  deps.logger.info("credit balances checked", { checked, diverged });
  return { checked, diverged };
}
