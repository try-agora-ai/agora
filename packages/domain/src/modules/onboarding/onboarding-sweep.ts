import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Email } from "../../ports/mailer.ts";
import { findWorkspacePlan } from "../billing/index.ts";
import { findWorkspace, holdActiveRole, listMemberRecords, sendEmailWithOutcome } from "../identity/index.ts";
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

// ADR-0174: the lifecycle emails to a workspace's Owners, once per kind and Owner, and the activation signals,
// once per workspace, by a sweep of the run worker. Only the workspaces created on the web (with their onboarding row,
// born in the Trial) take part. Never the content of a Room.

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** The Trial (30 days) and the days after its end the last email may still go out, with some to spare. */
const LOOKBACK_MS = 40 * DAY_MS;
/** "Activated" counts the first 7 days; a day more lets a Run asked on the seventh day finish. */
const ACTIVATION_READ_MS = ACTIVATION_WINDOW_MS + DAY_MS;
/** The answered Runs read per page, until the first 7 days and a first answer to a person are covered. */
const RUNS_PER_PAGE = 200;

export type OnboardingSweepResult = {
  emails: Array<{ kind: LifecycleEmailKind; outcome: LifecycleEmailOutcome }>;
  firstValues: Array<{ seconds: number }>;
  activated: number;
};

/**
 * Told of each email and signal as soon as it is written, so a later workspace that fails the sweep does not lose the
 * ones already recorded (their marks keep them from being found again).
 */
export type OnboardingRecorder = {
  email(kind: LifecycleEmailKind, outcome: LifecycleEmailOutcome): void;
  firstValue(seconds: number): void;
  activated(): void;
};

/**
 * ADR-0174: the sweep of the run worker. Each workspace created on the web in the last 40 days is read within its own
 * scope: each lifecycle email whose window it is in is claimed and sent once, and each activation signal it reached is
 * marked once. The windows keep a late sweep (a deploy, a worker down) from sending a welcome days later.
 */
export async function sweepOnboarding(
  deps: Pick<Deps, "db" | "clock" | "logger" | "mailer">,
  { recorder, runsPerPage = RUNS_PER_PAGE }: { recorder?: OnboardingRecorder; runsPerPage?: number } = {},
): Promise<OnboardingSweepResult> {
  const now = deps.clock.now();
  const result: OnboardingSweepResult = { emails: [], firstValues: [], activated: 0 };
  const record: OnboardingRecorder = {
    email: (kind, outcome) => {
      result.emails.push({ kind, outcome });
      recorder?.email(kind, outcome);
    },
    firstValue: (seconds) => {
      result.firstValues.push({ seconds });
      recorder?.firstValue(seconds);
    },
    activated: () => {
      result.activated += 1;
      recorder?.activated();
    },
  };
  for (const row of await dangerouslyListOnboardingsCreatedSince(deps.db, new Date(now.getTime() - LOOKBACK_MS))) {
    const scope = { workspaceId: row.workspaceId };
    const age = now.getTime() - row.createdAt.getTime();
    // Once the first value is marked, the Runs only matter for "activated", while its days can still be read.
    const needsRuns = row.firstValueAt === null || (row.activatedAt === null && age < ACTIVATION_READ_MS);
    const runs = needsRuns
      ? await answeredRunsByPeople(deps, scope, { createdAt: row.createdAt, now, runsPerPage })
      : [];
    await signal(deps, scope, row, runs, now, record);
    const answered = row.firstValueAt !== null || runs.length > 0;
    const due = await emailsDue(deps, scope, row, answered, now);
    if (due.length > 0) await sendToOwners(deps, scope, due, now, record);
  }
  return result;
}

/**
 * The workspace's Runs a person asked for (not a Routine's firing, not an agent) that were answered, oldest first. Paged
 * and filtered before any cut, so Runs of Routines never hide a person's: it reads on until the first 7 days are past
 * with a first answer found, or the Runs end.
 */
async function answeredRunsByPeople(
  deps: Pick<Deps, "db">,
  scope: WorkspaceScope,
  { createdAt, now, runsPerPage }: { createdAt: Date; now: Date; runsPerPage: number },
): Promise<AnsweredRun[]> {
  const windowEnd = createdAt.getTime() + ACTIVATION_WINDOW_MS;
  const runs: AnsweredRun[] = [];
  let after: { createdAt: Date; id: string } | undefined;
  for (;;) {
    const rows = await listAnsweredRuns(deps.db, scope, { asOf: now, limit: runsPerPage, after });
    const byPeople = await findTriggersByPeople(
      deps.db,
      scope,
      rows.map((row) => ({ roomId: row.roomId, seq: row.triggerSeq })),
    );
    for (const row of rows) {
      if (byPeople.has(`${row.roomId}:${row.triggerSeq}`))
        runs.push({ requestedAt: row.createdAt, answeredAt: row.finishedAt, requestedBy: row.requestedBy });
    }
    const last = rows.at(-1);
    if (last === undefined || rows.length < runsPerPage) return runs;
    if (runs.length > 0 && last.createdAt.getTime() >= windowEnd) return runs;
    after = { createdAt: last.createdAt, id: last.id };
  }
}

async function signal(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  scope: WorkspaceScope,
  row: OnboardingSweepRow,
  runs: AnsweredRun[],
  now: Date,
  record: OnboardingRecorder,
): Promise<void> {
  const workspaceId = toPublicId("workspace", scope.workspaceId);
  const firstValue = row.firstValueAt === null ? firstValueOf({ createdAt: row.createdAt, runs }) : null;
  if (firstValue !== null && (await markOnboardingSignal(deps.db, scope, { signal: "first_value", now }))) {
    record.firstValue(firstValue.seconds);
    // ADR-0014: the id and a number only.
    deps.logger.info("onboarding first value", { workspaceId, secondsSinceCreated: firstValue.seconds });
  }
  const age = now.getTime() - row.createdAt.getTime();
  if (row.activatedAt !== null || age >= ACTIVATION_READ_MS) return;
  // The source counts only if it was there within the 7 days: seen then, it is marked (even before any Run is answered),
  // and the day after them, only for a Run asked in them to finish, reads the mark; one connected on the eighth day
  // does not activate.
  let hasSource = row.sourceSeenAt !== null;
  if (!hasSource && age < ACTIVATION_WINDOW_MS) {
    const usable = (await hasUsableTool(deps.db, scope)) || (await hasUsableKnowledgeConnection(deps.db, scope));
    // The time is taken after the reading, not at the start of the sweep: a reading that ended within the 7 days saw a
    // source that was there in them, and the mark carries that time.
    const seenAt = deps.clock.now();
    hasSource = usable && seenAt.getTime() < row.createdAt.getTime() + ACTIVATION_WINDOW_MS;
    if (hasSource) await markOnboardingSignal(deps.db, scope, { signal: "source_seen", now: seenAt });
  }
  if (runs.length === 0) return;
  if (!isActivated({ createdAt: row.createdAt, runs, hasSource })) return;
  if (!(await markOnboardingSignal(deps.db, scope, { signal: "activated", now }))) return;
  record.activated();
  deps.logger.info("onboarding activated", { workspaceId });
}

/** The lifecycle emails whose window the workspace is in now; the claim decides whether each one still goes out. */
async function emailsDue(
  deps: Pick<Deps, "db">,
  scope: WorkspaceScope,
  row: OnboardingSweepRow,
  answered: boolean,
  now: Date,
): Promise<LifecycleEmailKind[]> {
  const age = now.getTime() - row.createdAt.getTime();
  const due: LifecycleEmailKind[] = [];
  if (age < DAY_MS) due.push("welcome");
  // No Run a person asked for was answered yet: the team is still waiting for a first task.
  if (age >= DAY_MS && age < 3 * DAY_MS && !answered) due.push("first_task_nudge");
  // Alone: one active person in the workspace; a removed member does not count, nor an invite not yet accepted.
  if (age >= 3 * DAY_MS && age < 7 * DAY_MS && (await listMemberRecords(deps.db, scope)).length <= 1)
    due.push("invite_nudge");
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
 * email that was not sent or failed is not tried again (its row keeps the outcome). Each Owner is checked again in the
 * claim's own transaction (`claimForActiveOwner`), so one removed or no longer an Owner meanwhile gets none.
 */
async function sendToOwners(
  deps: Pick<Deps, "db" | "logger" | "mailer">,
  scope: WorkspaceScope,
  kinds: LifecycleEmailKind[],
  now: Date,
  record: OnboardingRecorder,
): Promise<void> {
  const workspace = await findWorkspace(deps.db, scope, scope.workspaceId);
  const plan = await findWorkspacePlan(deps, scope);
  const owners = (await listMemberRecords(deps.db, scope)).filter((member) => canSetUpWorkspace(member));
  for (const kind of kinds) {
    for (const owner of owners) {
      if (!(await claimForActiveOwner(deps, scope, { kind, userId: owner.userId, now }))) continue;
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
      record.email(kind, outcome);
    }
  }
}

/**
 * Claims the email of `kind` to `userId` only while they are an active Owner, in one transaction holding the workspace
 * row `FOR SHARE` (ADR-0026, order of locks): a removal or a change of role, which takes that row first, either
 * finished before (and the claim is refused) or waits until the claim is written.
 */
async function claimForActiveOwner(
  deps: Pick<Deps, "db">,
  scope: WorkspaceScope,
  input: { kind: LifecycleEmailKind; userId: string; now: Date },
): Promise<boolean> {
  return deps.db.transaction(async (tx) => {
    const asOwner = { userId: input.userId, workspaceId: scope.workspaceId, role: "owner" as const };
    const role = await holdActiveRole(tx, asOwner, input.userId);
    if (role === null || !canSetUpWorkspace({ role })) return false;
    return claimLifecycleEmail(tx, scope, input);
  });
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
        `The agents of ${name} have not answered a first task yet.`,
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
