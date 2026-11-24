/**
 * #1369 (ADR-0164): whether one more Run of the workspace may start working now: `limit` is how many may work at once
 * (`null`, no limit: the switch off, or the `internal` plan), `working` how many already do. Reaching the limit
 * exactly is the last place; past it, the Run waits queued.
 */
export function canStartWorking(facts: { working: number; limit: number | null }): boolean {
  return facts.limit === null || facts.working < facts.limit;
}

/** #1369: the credit caps of one agent, in millicredits (`null`, no cap for that period), and what reaching one does. */
export type AgentCapFacts = {
  mode: "hard" | "warn";
  dailyMillicredits: number | null;
  cycleMillicredits: number | null;
  spentTodayMillicredits: number;
  spentInCycleMillicredits: number;
};

/**
 * #1369 (ADR-0164): what a new Run of the agent meets: `allow` under every cap; at or past one, `refuse` in `hard`
 * mode and `warn` in `warn` mode. Reaching a cap exactly is reaching it: the next Run would spend past it.
 */
export function agentCapDecision(facts: AgentCapFacts | null): "allow" | "warn" | "refuse" {
  if (facts === null) return "allow";
  const reached = (cap: number | null, spent: number) => cap !== null && spent >= cap;
  if (!reached(facts.dailyMillicredits, facts.spentTodayMillicredits)) {
    if (!reached(facts.cycleMillicredits, facts.spentInCycleMillicredits)) return "allow";
  }
  return facts.mode === "hard" ? "refuse" : "warn";
}
