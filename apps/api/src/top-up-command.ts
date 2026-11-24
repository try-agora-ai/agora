import { fromPublicId } from "@agora/contracts";
import { type Deps, inspectAutoTopUp, settleAbandonedTopUp } from "@agora/domain";
import { recordCreditEntries } from "@agora/telemetry";
import { assertNever } from "./routes/rooms.problems.ts";

// ADR-0161: the operator reads a workspace's automatic top-up and settles a charge whose fate the provider never told
// (abandoned), which holds the automatic top-up until then, by asking the provider for its invoice: `bun run
// ops:top-up <command>` here, `node dist/top-up.mjs <command>` in the API's container.

export const USAGE = [
  "Usage: top-up <command>",
  "  show <workspace_…>                the automatic top-up, its open charge and what was paid this month",
  "  settle <workspace_…> --by <operator>",
  "                                    settle the abandoned charge by its invoice at the payment provider",
  "<operator> is a short handle, never an email.",
].join("\n");

type Outcome = { ok: boolean; output: string };

const refused = { ok: false, output: USAGE };
const HANDLE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const minute = (at: Date) => at.toISOString().slice(0, 16).replace("T", " ");

/** Runs one command and says what to print and whether it worked; nothing is printed here. */
export async function runTopUpCommand(deps: Pick<Deps, "db" | "clock" | "logger" | "payments">, args: string[]) {
  const [command, publicId = "", ...rest] = args;
  const workspaceId = fromPublicId("workspace", publicId);
  if (!workspaceId) return refused;
  const scope = { workspaceId };

  switch (command) {
    case "show": {
      if (rest.length > 0) return refused;
      const { rule, open, paidThisMonthCredits } = await inspectAutoTopUp(deps, scope);
      const lines = [
        rule === null
          ? "no automatic top-up"
          : `below ${rule.thresholdCredits} credits, a pack of ${rule.packCredits}, up to ${rule.monthlyLimitCredits} a month${rule.pausedReason ? ` (paused: ${rule.pausedReason})` : ""}`,
        open === null
          ? "no open charge"
          : `open charge ${open.charge} (${open.status}): ${open.credits} credits, ${open.attempts} tries, made ${minute(open.createdAt)}, last tried ${minute(open.attemptedAt)}`,
        `paid this month: ${paidThisMonthCredits} credits`,
      ];
      return { ok: true, output: lines.join("\n") } satisfies Outcome;
    }
    case "settle": {
      const [flag, by = "", ...extra] = rest;
      if (flag !== "--by" || !HANDLE.test(by) || extra.length > 0) return refused;
      const payments = deps.payments;
      if (payments === undefined) return { ok: false, output: "the payment provider is not configured" };
      const settled = await settleAbandonedTopUp({ ...deps, payments }, scope);
      if (!settled.ok) {
        switch (settled.error.code) {
          case "no_abandoned_charge":
            return { ok: false, output: `${publicId} has no abandoned charge` };
          case "too_recent":
            return { ok: false, output: "no invoice found yet; the last try is under an hour old, try again later" };
          default:
            return assertNever(settled.error);
        }
      }
      recordCreditEntries(settled.value.entries);
      // ADR-0014: the operator's handle and the charge's reference, nothing of the customer.
      deps.logger.info("automatic top-up charge settled", {
        workspaceId: publicId,
        charge: settled.value.charge,
        settled: settled.value.settled,
        by: `operator:${by}`,
      });
      const said = {
        paid: "was paid: its credits are granted",
        voided: "had an open invoice, now voided: nothing was charged",
        void: "had a void invoice: nothing was charged",
        no_invoice: "made no invoice: nothing was charged",
      }[settled.value.settled];
      return { ok: true, output: `charge ${settled.value.charge} ${said}; the automatic top-up resumes` };
    }
    default:
      return refused;
  }
}
