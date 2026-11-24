import { fromPublicId } from "@agora/contracts";
import { type Deps, findWorkspacePlan, isPlanId, PLAN_CATALOG, PLANS, setWorkspacePlan } from "@agora/domain";
import { recordCreditEntries, recordPlanTransition } from "@agora/telemetry";
import { formatCredits } from "./credits-command.ts";
import { assertNever } from "./routes/rooms.problems.ts";

// #1325 (ADR-0149): the operator sets and reads a workspace's plan, without a deploy: `bun run ops:plan <command>`
// here, `node dist/plan.mjs <command>` in the API's container. Setting a plan grants its cycle's credits, once.

export const USAGE = [
  "Usage: plan <command>",
  "  set <workspace_…> <plan> --by <operator>",
  "                                   put the workspace on the plan and grant the cycle's credits, once",
  "  show <workspace_…>               the plan, its cycle, its limits and every change",
  `Plans: ${PLANS.join(", ")}`,
  "<operator> is a short handle, never an email.",
].join("\n");

type CommandDeps = Pick<Deps, "db" | "clock" | "logger">;
type Outcome = { ok: boolean; output: string };

const refused = { ok: false, output: USAGE };
const HANDLE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const GB = 1_000_000_000;

const day = (at: Date) => at.toISOString().slice(0, 10);

/** Bytes as the operator reads them: whole gigabytes when they are, bytes otherwise. */
const bytes = (n: number) => (n % GB === 0 ? `${n / GB} GB` : `${n} bytes`);

/** Runs one command and says what to print and whether it worked; nothing is printed here. */
export async function runPlanCommand(deps: CommandDeps, args: string[]): Promise<Outcome> {
  const [command, publicId = "", ...rest] = args;
  const workspaceId = fromPublicId("workspace", publicId);
  if (!workspaceId) return refused;
  const scope = { workspaceId };

  switch (command) {
    case "set": {
      const [plan = "", flag, by = "", ...extra] = rest;
      if (!isPlanId(plan) || flag !== "--by" || !HANDLE.test(by) || extra.length > 0) return refused;
      const set = await setWorkspacePlan(deps, scope, { plan, actor: `operator:${by}` });
      if (!set.ok) {
        switch (set.error.code) {
          case "workspace_not_found":
            return { ok: false, output: `no workspace ${publicId}` };
          case "balance_limit_reached":
            return { ok: false, output: "the plan is set, but its credits would pass the balance's limit" };
          case "insufficient_credits":
          case "invalid_amount":
          case "idempotency_key_reused":
            throw new Error(`granting a plan's cycle failed: ${set.error.code}`);
          default:
            return assertNever(set.error);
        }
      }
      recordCreditEntries(set.value.entries);
      if (set.value.statusChange) recordPlanTransition("operator", set.value.statusChange.to);
      const { plan: now, changed, grantedMillicredits } = set.value;
      const until = now.cycleEndsAt ? ` until ${day(now.cycleEndsAt)}` : "";
      const granted =
        grantedMillicredits > 0 ? `granted ${formatCredits(grantedMillicredits)} credits` : "nothing granted";
      return {
        ok: true,
        output: `${publicId} is ${changed ? "on" : "already on"} ${now.plan} (${now.status})${until}; ${granted}`,
      };
    }
    case "show": {
      if (rest.length > 0) return refused;
      const plan = await findWorkspacePlan(deps, scope);
      if (!plan) return { ok: false, output: `no workspace ${publicId}` };
      const terms = PLAN_CATALOG[plan.plan];
      const cycle =
        plan.cycleStartedAt && plan.cycleEndsAt
          ? `cycle ${day(plan.cycleStartedAt)} to ${day(plan.cycleEndsAt)}`
          : "no cycle";
      const changes = plan.changes.map(
        (change) =>
          `${day(change.changedAt)} ${change.previousPlan ?? "none"} -> ${change.plan} by ${change.changedBy}`,
      );
      return {
        ok: true,
        output: [
          ...limitLines(`${plan.plan} (${plan.status}), ${cycle}`, terms),
          ...(changes.length > 0 ? changes : ["no changes"]),
        ].join("\n"),
      };
    }
    default:
      return refused;
  }
}

/** The plan's limits, on the head line when it has none. */
function limitLines(head: string, terms: (typeof PLAN_CATALOG)[keyof typeof PLAN_CATALOG]): string[] {
  const { storedFileBytesLimit: files, indexedChunksLimit: chunks, allowedModels: models } = terms;
  if (files === null && chunks === null && models === null) return [`${head}, no limits`];
  const limits = [
    files === null ? "files unlimited" : `files ${bytes(files)}`,
    chunks === null ? "knowledge unlimited" : `knowledge ${chunks} chunks`,
    models === null ? "every model" : `models ${models.join(", ")}`,
  ];
  return [head, `limits: ${limits.join(", ")}`];
}
