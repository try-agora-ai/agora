import { randomUUID } from "node:crypto";
import { fromPublicId } from "@agora/contracts";
import {
  adjustCredits,
  CREDIT_GRANT_KINDS,
  type CreditGrantKind,
  type Deps,
  findCreditBalance,
  grantCredits,
} from "@agora/domain";
import { recordCreditEntries } from "@agora/telemetry";
import { assertNever } from "./routes/rooms.problems.ts";

// #1318 (ADR-0146): the operator grants and corrects a workspace's credits and reads its balance, without a deploy:
// `bun run ops:credits <command>` here, `node dist/credits.mjs <command>` in the API's container.

export const USAGE = [
  "Usage: credits <command>",
  "  grant <workspace_…> <credits> --kind <kind> --by <operator> [--expires <YYYY-MM-DD>] [--reason <text>]",
  "                                   add a grant; without --expires it never expires",
  "  adjust <workspace_…> <±credits> --by <operator> --reason <text>",
  "                                   correct the balance: up adds a grant, down takes from the grants",
  "  list <workspace_…>               the balance and each grant, in the order credits are spent",
  `Kinds: ${CREDIT_GRANT_KINDS.filter((kind) => kind !== "operator_adjustment").join(", ")}`,
  "Credits take up to three decimals (millicredits). <operator> is a short handle, never an email.",
].join("\n");

type CommandDeps = Pick<Deps, "db" | "clock" | "logger">;
type Outcome = { ok: boolean; output: string };

const refused = { ok: false, output: USAGE };
const HANDLE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const CREDITS = /^([+-]?)(\d{1,9})(?:\.(\d{1,3}))?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Credits as typed (`12.5`, `-3`) to whole millicredits; `null` for anything finer than a millicredit. */
function parseCredits(text: string, signed: boolean): number | null {
  const match = CREDITS.exec(text);
  if (!match) return null;
  const [, sign = "", whole = "0", fraction = ""] = match;
  if (sign !== "" && !signed) return null;
  const amount = Number(whole) * 1_000 + Number(fraction.padEnd(3, "0"));
  return sign === "-" ? -amount : amount;
}

/** Millicredits as credits, exact: `12500` is `12.5`. */
export function formatCredits(millicredits: number): string {
  const sign = millicredits < 0 ? "-" : "";
  const abs = Math.abs(millicredits);
  const fraction = String(abs % 1_000)
    .padStart(3, "0")
    .replace(/0+$/, "");
  return `${sign}${Math.floor(abs / 1_000)}${fraction === "" ? "" : `.${fraction}`}`;
}

/** Splits `--name value` pairs from the positional words; `null` on a flag without a value or one given twice. */
function parseArgs(args: string[]): { words: string[]; flags: Map<string, string> } | null {
  const words: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (!arg.startsWith("--")) {
      words.push(arg);
      continue;
    }
    const value = args[i + 1];
    if (value === undefined || flags.has(arg)) return null;
    flags.set(arg, value);
    i += 1;
  }
  return { words, flags };
}

const isGrantKind = (kind: string): kind is CreditGrantKind =>
  kind !== "operator_adjustment" && CREDIT_GRANT_KINDS.some((known) => known === kind);

/** Runs one command and says what to print and whether it worked; nothing is printed here. */
export async function runCreditsCommand(deps: CommandDeps, args: string[]): Promise<Outcome> {
  const parsed = parseArgs(args);
  if (!parsed) return refused;
  const { words, flags } = parsed;
  const [command, publicId = "", amountText, ...rest] = words;
  const workspaceId = fromPublicId("workspace", publicId);
  if (!workspaceId || rest.length > 0) return refused;
  const scope = { workspaceId };
  const allowed = (...names: string[]) => [...flags.keys()].every((name) => names.includes(name));
  const by = flags.get("--by");
  const actor = by !== undefined && HANDLE.test(by) ? `operator:${by}` : null;

  switch (command) {
    case "grant": {
      const kind = flags.get("--kind") ?? "";
      const amount = parseCredits(amountText ?? "", false);
      const expires = flags.get("--expires");
      if (!allowed("--kind", "--by", "--expires", "--reason") || !actor || !isGrantKind(kind) || !amount) {
        return refused;
      }
      if (expires !== undefined && !DATE.test(expires)) return refused;
      const expiresAt = expires === undefined ? null : new Date(`${expires}T00:00:00Z`);
      // A date JavaScript rolls over (2027-02-30 is March 2) is not the one the operator typed.
      if (expiresAt && expiresAt.toISOString().slice(0, 10) !== expires) return refused;
      if (expiresAt && !(expiresAt > deps.clock.now())) {
        return { ok: false, output: `--expires ${expires} is not in the future` };
      }
      const granted = await grantCredits(deps, scope, {
        kind,
        amountMillicredits: amount,
        expiresAt,
        source: "operator",
        actor,
        reason: flags.get("--reason"),
        idempotencyKey: `operator:${randomUUID()}`,
      });
      if (!granted.ok) return failure(publicId, granted.error);
      recordCreditEntries(granted.value.entries);
      const until = expires === undefined ? "never expires" : `expires ${expires}`;
      return balanceLine(deps, scope, `granted ${formatCredits(amount)} credits to ${publicId} (${kind}, ${until})`);
    }
    case "adjust": {
      const amount = parseCredits(amountText ?? "", true);
      const reason = flags.get("--reason") ?? "";
      if (!allowed("--by", "--reason") || !actor || !amount || reason.trim() === "") return refused;
      const adjusted = await adjustCredits(deps, scope, {
        amountMillicredits: amount,
        actor,
        reason,
        idempotencyKey: `operator:${randomUUID()}`,
      });
      if (!adjusted.ok) return failure(publicId, adjusted.error);
      recordCreditEntries(adjusted.value.entries);
      return balanceLine(deps, scope, `adjusted ${publicId} by ${formatCredits(amount)} credits`);
    }
    case "list": {
      if (amountText !== undefined || flags.size > 0) return refused;
      const balance = await findCreditBalance(deps, scope);
      if (!balance) return { ok: false, output: `no workspace ${publicId}` };
      const lines = [
        `available ${formatCredits(balance.availableMillicredits)}, reserved ${formatCredits(balance.reservedMillicredits)}`,
        ...balance.grants.map(
          (grant) =>
            `${grant.kind} ${formatCredits(grant.remainingMillicredits)} of ${formatCredits(grant.amountMillicredits)}` +
            `, ${grant.expiresAt ? `expires ${grant.expiresAt.toISOString().slice(0, 10)}` : "never expires"}` +
            `, by ${grant.grantedBy} on ${grant.createdAt.toISOString().slice(0, 10)}`,
        ),
      ];
      return { ok: true, output: lines.join("\n") };
    }
    default:
      return refused;
  }
}

async function balanceLine(deps: CommandDeps, scope: { workspaceId: string }, done: string): Promise<Outcome> {
  const balance = await findCreditBalance(deps, scope);
  return { ok: true, output: `${done}; available ${formatCredits(balance?.availableMillicredits ?? 0)}` };
}

function failure(
  publicId: string,
  error:
    | { code: "workspace_not_found" | "invalid_amount" | "idempotency_key_reused" | "balance_limit_reached" }
    | { code: "insufficient_credits"; availableMillicredits: number },
): Outcome {
  switch (error.code) {
    case "workspace_not_found":
      return { ok: false, output: `no workspace ${publicId}` };
    case "balance_limit_reached":
      return { ok: false, output: "the workspace's balance would pass its limit" };
    case "insufficient_credits":
      return { ok: false, output: `not enough credits: available ${formatCredits(error.availableMillicredits)}` };
    case "invalid_amount":
    case "idempotency_key_reused":
      return refused;
    default:
      return assertNever(error);
  }
}
