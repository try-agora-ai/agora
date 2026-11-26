import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentRecord, listAgentNames } from "../agents/index.ts";
import { agentCapDecision, canManageAgentCaps, canSeeBilling } from "../policy/index.ts";
import {
  type AgentCapRow,
  findAgentCreditCap,
  listAgentCreditCapRows,
  sumAgentSpendSince,
  upsertAgentCreditCap,
} from "./agent-credit-cap.repo.ts";
import { readWorkspacePlan } from "./billing.repo.ts";
import type { AgentCapMode } from "./billing.schema.ts";

// #1369 (ADR-0164): an agent's credit caps, per UTC day and per cycle of the plan, read and set by whoever manages
// Billing, and met by the agent's new Runs at their admission.

const MILLICREDITS_PER_CREDIT = 1_000;

/** The start of the UTC day `now` is in. */
const startOfUtcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/** The start of the plan's cycle; with no plan of its own (nothing is debited), the UTC month's. */
const cycleStartOf = (now: Date, cycleStartedAt: Date | undefined) =>
  cycleStartedAt ?? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

async function spendOf(
  db: Db | Tx,
  scope: WorkspaceScope,
  agentIds: string[],
  now: Date,
  cycleStartedAt: Date | undefined,
) {
  const [today, cycle] = await Promise.all([
    sumAgentSpendSince(db, scope, agentIds, startOfUtcDay(now)),
    sumAgentSpendSince(db, scope, agentIds, cycleStartOf(now, cycleStartedAt)),
  ]);
  return (agentId: string) => ({ today: today.get(agentId) ?? 0, cycle: cycle.get(agentId) ?? 0 });
}

/**
 * ADR-0164: what the agent's caps answer to a new Run of it, in the admission's transaction (a workspace with a plan of
 * its own and the switch on): `refuse` (hard, a cap reached), `warn` (warn, a cap reached, logged here) or `allow`.
 */
export async function agentCapIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger">,
  scope: WorkspaceScope,
  input: { agentId: string; cycleStartedAt: Date },
): Promise<"allow" | "warn" | "refuse"> {
  const cap = await findAgentCreditCap(tx, scope, input.agentId);
  if (cap === null) return "allow";
  const spent = (await spendOf(tx, scope, [input.agentId], deps.clock.now(), input.cycleStartedAt))(input.agentId);
  const decision = agentCapDecision({
    mode: cap.mode,
    dailyMillicredits: cap.dailyCredits === null ? null : cap.dailyCredits * MILLICREDITS_PER_CREDIT,
    cycleMillicredits: cap.cycleCredits === null ? null : cap.cycleCredits * MILLICREDITS_PER_CREDIT,
    spentTodayMillicredits: spent.today,
    spentInCycleMillicredits: spent.cycle,
  });
  // ADR-0014: ids and the mode only. The source of the count of caps reached by mode; a refusal is also counted as
  // `run admission refused` with `agent_cap`.
  if (decision !== "allow") {
    deps.logger.info("agent credit cap reached", { agentId: toPublicId("agent", input.agentId), mode: cap.mode });
  }
  return decision;
}

/** An agent's caps as Billing shows them: in credits, with what it spent today and in the cycle. */
export type AgentCreditCapView = {
  agentId: string;
  name: string;
  cap: { mode: AgentCapMode; dailyCredits: number | null; cycleCredits: number | null } | null;
  spentTodayCredits: number;
  spentInCycleCredits: number;
};

/**
 * #1369: the workspace's agents with their caps and what each spent today and in the cycle, for whoever sees Billing
 * (an Owner or a Manager, #1378); anyone else gets `not_found`, a 404. Archived agents are left out: they start nothing.
 */
export async function listAgentCreditCaps(
  deps: Pick<Deps, "db" | "clock">,
  auth: AuthContext,
): Promise<Result<AgentCreditCapView[], { code: "not_found" }>> {
  if (!canSeeBilling(auth)) return err({ code: "not_found" });
  const [agents, caps, plan] = await Promise.all([
    listAgentNames(deps.db, auth),
    listAgentCreditCapRows(deps.db, auth),
    readWorkspacePlan(deps.db, auth),
  ]);
  const active = agents.filter((agent) => !agent.archived);
  const capOf = new Map(caps.map((cap) => [cap.agentId, cap]));
  const spent = await spendOf(
    deps.db,
    auth,
    active.map((agent) => agent.id),
    deps.clock.now(),
    plan?.cycleStartedAt,
  );
  return ok(
    active.map((agent) => {
      const cap = capOf.get(agent.id);
      const { today, cycle } = spent(agent.id);
      return {
        agentId: agent.id,
        name: agent.name,
        cap: cap ? { mode: cap.mode, dailyCredits: cap.dailyCredits, cycleCredits: cap.cycleCredits } : null,
        spentTodayCredits: Math.floor(today / MILLICREDITS_PER_CREDIT),
        spentInCycleCredits: Math.floor(cycle / MILLICREDITS_PER_CREDIT),
      };
    }),
  );
}

/**
 * #1369: sets the agent's caps (`null`, no cap for that period), for whoever manages them (an Owner or a Manager,
 * #1378). Anyone else, and an agent not of the workspace, get `agent_not_found`, a 404.
 */
export async function setAgentCreditCap(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: Omit<AgentCapRow, "agentId"> & { agentId: string },
): Promise<Result<void, { code: "agent_not_found" }>> {
  if (!canManageAgentCaps(auth)) return err({ code: "agent_not_found" });
  const found = await findAgentRecord(deps.db, auth, input.agentId);
  if (found?.origin !== "workspace") return err({ code: "agent_not_found" });
  const at = deps.clock.now();
  await upsertAgentCreditCap(deps.db, auth, { ...input, id: uuidv7(at), updatedBy: auth.userId, at });
  // ADR-0014: ids and numbers only.
  deps.logger.info("agent credit cap set", {
    agentId: toPublicId("agent", input.agentId),
    mode: input.mode,
    dailyCredits: input.dailyCredits,
    cycleCredits: input.cycleCredits,
  });
  return ok(undefined);
}
