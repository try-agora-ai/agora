/**
 * ADR-0151: what a working Run may still spend in credits, for the check before each call to the model, which cannot
 * wait for the database: read at the attempt's start (the workspace's spendable credits and the Run's own reservation),
 * less each call's credits as its usage arrives, and brought down to the ledger's own figure as each debit lands, when
 * other Runs of the workspace spent meanwhile. `undefined` when running out stops nothing.
 */
export function runCreditGuard(start: { available: number; held: number } | null) {
  if (start === null) return undefined;
  let left = start.available + start.held;
  return {
    /** A call to the model was heard, costing `millicredits`. */
    spend(millicredits: number): void {
      left -= millicredits;
    },
    /** A debit landed, and the workspace has `available` after it. */
    landed(available: number): void {
      left = Math.min(left, available + start.held);
    },
    /** No credit left: no call to the model is made. */
    exhausted: (): boolean => left <= 0,
    /** Below zero: the last call cost more than was left, and its reply is not posted, as past any limit (ADR-0036). */
    overdrawn: (): boolean => left < 0,
  };
}

export type RunCreditGuard = NonNullable<ReturnType<typeof runCreditGuard>>;
