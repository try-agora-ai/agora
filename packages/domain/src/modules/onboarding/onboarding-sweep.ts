import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Email } from "../../ports/mailer.ts";
import { findWorkspacePlan } from "../billing/index.ts";
import { findWorkspace, hasTeammates, listMemberRecords, sendEmailWithOutcome } from "../identity/index.ts";
import { hasUsableKnowledgeConnection, hasUsableTool } from "../library/index.ts";
import { canSetUpWorkspace } from "../policy/index.ts";
import { findTriggersByPeople } from "../rooms/index.ts";
import { listAnsweredRuns } from "../runs/index.ts";
import { ACTIVATION_WINDOW_MS, type AnsweredRun, firstValueOf, isActivated } from "./activation.ts";
import { claimLifecycleEmail, recordLifecycleEmailOutcome } from "./lifecycle-email.repo.ts";
import {
  dangerouslyListOnboardingsCreatedSince,
  markOnboardingSignal,
  type OnboardingSweepRow,
} from "./onboarding.repo.ts";
import type { LifecycleEmailKind, LifecycleEmailOutcome } from "./onboarding.schema.ts";

// ADR-0174: the lifecycle emails to a workspace's Owners, once per workspace and kind, and the activation signals,
// once per workspace, by a sweep of the run worker. Only the workspaces created on the web (with their onboarding row,
// born in the Trial) take part. Never the content of a Room.

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** The Trial (30 days) and the days after its end the last email may still go out, with some to spare. */
const LOOKBACK_MS = 40 * DAY_MS;
/** "Activated" counts the first 7 days; a day more lets a Run asked on the seventh day finish. */
const ACTIVATION_READ_MS = ACTIVATION_WINDOW_MS + DAY_MS;
/** The answered Runs read per workspace: far more than the 5 that activate it. */
const RUNS_READ = 500;

export type OnboardingSweepResult = {
  emails: Array<{ kind: LifecycleEmailKind; outcome: LifecycleEmailOutcome }>;
  firstValues: Array<{ seconds: number }>;
  activated: number;
};

/**
 * ADR-0174: the sweep of the run worker. Each workspace created on the web in the last 40 days is read within its own
 * scope: each lifecycle email whose window it is in is claimed and sent once, and each activation signal it reached is
 * marked once. The windows keep a late sweep (a deploy, a worker down) from sending a welcome days later.
 */
export async function sweepOnboarding(
  deps: Pick<Deps, "db" | "clock" | "logger" | "mailer">,
): Promise<OnboardingSweepResult> {
  const now = deps.clock.now();
  const result: OnboardingSweepResult = { emails: [], firstValues: [], activated: 0 };
  for (const row of await dangerouslyListOnboardingsCreatedSince(deps.db, new Date(now.getTime() - LOOKBACK_MS))) {
    const scope = { workspaceId: row.workspaceId };
    const runs = await answeredRunsByPeople(deps, scope, now);
    await signal(deps, scope, row, runs, now, result);
    const due = await emailsDue(deps, scope, row, runs, now);
    if (due.length > 0) result.emails.push(...(await sendToOwners(deps, scope, due, now)));
  }
  return result;
}

/** The workspace's Runs a person asked for (not a Routine's firing, not an agent) that were answered. */
async function answeredRunsByPeople(deps: Pick<Deps, "db">, scope: WorkspaceScope, now: Date): Promise<AnsweredRun[]> {
  const rows = await listAnsweredRuns(deps.db, scope, { asOf: now, limit: RUNS_READ });
  const byPeople = await findTriggersByPeople(
    deps.db,
    scope,
    rows.map((row) => ({ roomId: row.roomId, seq: row.triggerSeq })),
  );
  return rows
    .filter((row) => byPeople.has(`${row.roomId}:${row.triggerSeq}`))
    .map((row) => ({ requestedAt: row.createdAt, answeredAt: row.finishedAt, requestedBy: row.requestedBy }));
}

async function signal(
  deps: Pick<Deps, "db" | "logger">,
  scope: WorkspaceScope,
  row: OnboardingSweepRow,
  runs: AnsweredRun[],
  now: Date,
  result: OnboardingSweepResult,
): Promise<void> {
  const workspaceId = toPublicId("workspace", scope.workspaceId);
  const firstValue = row.firstValueAt === null ? firstValueOf({ createdAt: row.createdAt, runs }) : null;
  if (firstValue !== null && (await markOnboardingSignal(deps.db, scope, { signal: "first_value", now }))) {
    result.firstValues.push(firstValue);
    // ADR-0014: the id and a number only.
    deps.logger.info("onboarding first value", { workspaceId, secondsSinceCreated: firstValue.seconds });
  }
  if (row.activatedAt !== null || now.getTime() - row.createdAt.getTime() >= ACTIVATION_READ_MS) return;
  if (runs.length === 0) return;
  const hasSource = (await hasUsableTool(deps.db, scope)) || (await hasUsableKnowledgeConnection(deps.db, scope));
  if (!isActivated({ createdAt: row.createdAt, runs, hasSource })) return;
  if (!(await markOnboardingSignal(deps.db, scope, { signal: "activated", now }))) return;
  result.activated += 1;
  deps.logger.info("onboarding activated", { workspaceId });
}

/** The lifecycle emails whose window the workspace is in now; the claim decides whether each one still goes out. */
async function emailsDue(
  deps: Pick<Deps, "db">,
  scope: WorkspaceScope,
  row: OnboardingSweepRow,
  runs: AnsweredRun[],
  now: Date,
): Promise<LifecycleEmailKind[]> {
  const age = now.getTime() - row.createdAt.getTime();
  const due: LifecycleEmailKind[] = [];
  if (age < DAY_MS) due.push("welcome");
  // No Run a person asked for was answered yet: the team is still waiting for a first task.
  if (age >= DAY_MS && age < 3 * DAY_MS && runs.length === 0) due.push("first_task_nudge");
  if (age >= 3 * DAY_MS && age < 7 * DAY_MS && !(await hasTeammates(deps.db, scope))) due.push("invite_nudge");
  const trialLeft = await trialLeftMs(deps, scope, now);
  if (trialLeft !== null) {
    if (trialLeft > DAY_MS && trialLeft <= 5 * DAY_MS) due.push("trial_ending_5_days");
    if (trialLeft > 0 && trialLeft <= DAY_MS) due.push("trial_ending_1_day");
    if (trialLeft <= 0 && trialLeft > -3 * DAY_MS) due.push("trial_ended");
  }
  return due;
}

/** How long until the workspace's Trial ends (negative once it ended); `null` once it is on another plan. */
async function trialLeftMs(deps: Pick<Deps, "db">, scope: WorkspaceScope, now: Date): Promise<number | null> {
  const plan = await findWorkspacePlan(deps, scope);
  if (plan?.plan !== "trial" || plan.status !== "trial" || plan.cycleEndsAt === null) return null;
  return plan.cycleEndsAt.getTime() - now.getTime();
}

/**
 * Each email of `kinds` to each Owner, claimed per kind and Owner: only the sweep that wrote the row sends, and an
 * email that was not sent or failed is not tried again (its row keeps the outcome).
 */
async function sendToOwners(
  deps: Pick<Deps, "db" | "logger" | "mailer">,
  scope: WorkspaceScope,
  kinds: LifecycleEmailKind[],
  now: Date,
): Promise<OnboardingSweepResult["emails"]> {
  const workspace = await findWorkspace(deps.db, scope, scope.workspaceId);
  const plan = await findWorkspacePlan(deps, scope);
  const owners = (await listMemberRecords(deps.db, scope)).filter((member) => canSetUpWorkspace(member));
  const emails: OnboardingSweepResult["emails"] = [];
  for (const kind of kinds) {
    for (const owner of owners) {
      if (!(await claimLifecycleEmail(deps.db, scope, { kind, userId: owner.userId, now }))) continue;
      const email = lifecycleEmailOf(kind, owner.email, {
        workspaceName: workspace?.name ?? "Your workspace",
        trialEndsAt: plan?.cycleEndsAt ?? null,
      });
      const outcome = await sendEmailWithOutcome(deps, email);
      await recordLifecycleEmailOutcome(deps.db, scope, { kind, userId: owner.userId, outcome });
      // ADR-0014: ids only, never the address or the text.
      deps.logger.info("lifecycle email", {
        workspaceId: toPublicId("workspace", scope.workspaceId),
        userId: toPublicId("user", owner.userId),
        kind,
        outcome,
      });
      emails.push({ kind, outcome });
    }
  }
  return emails;
}

const day = (at: Date) =>
  at.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** The email of `kind` to one Owner. English, as the interface (ADR-0015); no link, the run worker knows no web origin. */
function lifecycleEmailOf(
  kind: LifecycleEmailKind,
  to: string,
  input: { workspaceName: string; trialEndsAt: Date | null },
): Email {
  const name = input.workspaceName;
  const ends = input.trialEndsAt === null ? "soon" : `on ${day(input.trialEndsAt)}`;
  const billing = "An Owner picks a plan in Manage → Billing.";
  const content: Record<LifecycleEmailKind, { subject: string; lines: string[] }> = {
    welcome: {
      subject: `Welcome to Ágora: ${name} is ready`,
      lines: [
        `${name} is ready, and its free Trial has started: it ends ${ends}.`,
        "Your agents are in General. Mention one there with a first task, and it answers in the Room.",
        "Invite the people you work with from People, so they can work with the agents too.",
      ],
    },
    first_task_nudge: {
      subject: `Your team in ${name} is waiting for a first task`,
      lines: [
        `Nobody has asked the agents of ${name} for anything yet.`,
        "Open General and mention an agent with something you need done today: a summary, a draft, an answer.",
      ],
    },
    invite_nudge: {
      subject: `Invite the people you work with to ${name}`,
      lines: [
        `You are the only person in ${name} so far.`,
        "Invite the people you work with from People: the agents answer them in the same Rooms.",
      ],
    },
    trial_ending_5_days: {
      subject: `${name}'s Trial on Ágora ends in 5 days`,
      lines: [`${name}'s free Trial ends ${ends}.`, "When it ends, agents don't start new requests.", billing],
    },
    trial_ending_1_day: {
      subject: `${name}'s Trial on Ágora ends tomorrow`,
      lines: [`${name}'s free Trial ends ${ends}.`, "When it ends, agents don't start new requests.", billing],
    },
    trial_ended: {
      subject: `${name}'s Trial on Ágora has ended`,
      lines: [`${name}'s free Trial ended ${ends}.`, "Agents don't start new requests until there is a plan.", billing],
    },
  };
  const { subject, lines } = content[kind];
  return { kind, to, subject, text: lines.join("\n") };
}
