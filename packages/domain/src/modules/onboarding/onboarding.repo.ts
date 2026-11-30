import type { CompanyArea } from "@agora/contracts";
import { and, asc, gte, isNull } from "drizzle-orm";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { workspaceOnboarding } from "./onboarding.schema.ts";

// The only functions that touch `workspace_onboarding`. Each one is limited to the caller's workspace.

export type OnboardingRecord = {
  companyDescription: string | null;
  companyArea: CompanyArea | null;
  companyAnsweredAt: Date | null;
  teamTemplate: string | null;
  teamChosenAt: Date | null;
  inviteStepDoneAt: Date | null;
  knowledgeStepDoneAt: Date | null;
  planStepDoneAt: Date | null;
  checklistDismissedAt: Date | null;
};

const columns = {
  companyDescription: workspaceOnboarding.companyDescription,
  companyArea: workspaceOnboarding.companyArea,
  companyAnsweredAt: workspaceOnboarding.companyAnsweredAt,
  teamTemplate: workspaceOnboarding.teamTemplate,
  teamChosenAt: workspaceOnboarding.teamChosenAt,
  inviteStepDoneAt: workspaceOnboarding.inviteStepDoneAt,
  knowledgeStepDoneAt: workspaceOnboarding.knowledgeStepDoneAt,
  planStepDoneAt: workspaceOnboarding.planStepDoneAt,
  checklistDismissedAt: workspaceOnboarding.checklistDismissedAt,
};

/** Written with the workspace, in its transaction: nobody else sees the workspace yet (ADR-0029). */
export async function insertOnboarding(tx: Tx, auth: AuthContext, now: Date): Promise<void> {
  await tx.insert(workspaceOnboarding).values({ id: uuidv7(now), workspaceId: auth.workspaceId, createdAt: now });
}

export async function findOnboarding(db: Db | Tx, auth: AuthContext): Promise<OnboardingRecord | undefined> {
  const [row] = await db
    .select(columns)
    .from(workspaceOnboarding)
    .where(inWorkspace(workspaceOnboarding.workspaceId, auth));
  return row;
}

type OnboardingChange = Partial<{
  companyDescription: string | null;
  companyArea: CompanyArea | null;
  checklistDismissedAt: Date;
}>;

/** A single-row `UPDATE`: each step is an answer, the last one kept; `false` for a workspace without the row. */
export async function updateOnboarding(db: Db | Tx, auth: AuthContext, change: OnboardingChange): Promise<boolean> {
  const rows = await db
    .update(workspaceOnboarding)
    .set(change)
    .where(inWorkspace(workspaceOnboarding.workspaceId, auth))
    .returning({ id: workspaceOnboarding.id });
  return rows.length > 0;
}

/** #1412 (ADR-0172): the steps of the first run, in order, each ended once, by the column that says when. */
export type FirstRunStep = "company" | "team" | "knowledge" | "invite" | "plan";

const endColumns = {
  company: "companyAnsweredAt",
  team: "teamChosenAt",
  knowledge: "knowledgeStepDoneAt",
  invite: "inviteStepDoneAt",
  plan: "planStepDoneAt",
} as const;

/**
 * #1412 (ADR-0172): marks the step ended, once: `true` only for the caller whose `UPDATE … WHERE … IS NULL` ended it,
 * who then counts it; `false` when it had already ended, or for a workspace without the row.
 */
export async function endStep(db: Db | Tx, auth: AuthContext, step: FirstRunStep, now: Date): Promise<boolean> {
  const field = endColumns[step];
  const rows = await db
    .update(workspaceOnboarding)
    .set({ [field]: now })
    .where(and(inWorkspace(workspaceOnboarding.workspaceId, auth), isNull(workspaceOnboarding[field])))
    .returning({ id: workspaceOnboarding.id });
  return rows.length > 0;
}

/**
 * #1412 (ADR-0172): the team step's row, held until the caller's transaction ends, so the first template and the end
 * of the step are decided together; `undefined` for a workspace without the row.
 */
export async function lockTeamChoice(
  tx: Tx,
  auth: AuthContext,
): Promise<{ teamTemplate: string | null; teamChosenAt: Date | null } | undefined> {
  const [row] = await tx
    .select({ teamTemplate: workspaceOnboarding.teamTemplate, teamChosenAt: workspaceOnboarding.teamChosenAt })
    .from(workspaceOnboarding)
    .where(inWorkspace(workspaceOnboarding.workspaceId, auth))
    .for("update");
  return row;
}

/** #1412 (ADR-0172): writes the team step's choice, under the lock of `lockTeamChoice`. */
export async function writeTeamChoice(
  tx: Tx,
  auth: AuthContext,
  choice: { teamTemplate: string; teamChosenAt: Date },
): Promise<void> {
  await tx.update(workspaceOnboarding).set(choice).where(inWorkspace(workspaceOnboarding.workspaceId, auth));
}

/** #1414 (ADR-0174): a workspace the onboarding sweep reads: when it was created, and the signals it already gave. */
export type OnboardingSweepRow = {
  workspaceId: string;
  createdAt: Date;
  firstValueAt: Date | null;
  sourceSeenAt: Date | null;
  activatedAt: Date | null;
};

/**
 * #1414 (ADR-0174): crosses workspaces on purpose, for the onboarding sweep: the workspaces created on the web (the ones
 * with this row) since `since`, oldest first; each is then read within its own scope.
 */
export async function dangerouslyListOnboardingsCreatedSince(db: Db, since: Date): Promise<OnboardingSweepRow[]> {
  return db
    .select({
      workspaceId: workspaceOnboarding.workspaceId,
      createdAt: workspaceOnboarding.createdAt,
      firstValueAt: workspaceOnboarding.firstValueAt,
      sourceSeenAt: workspaceOnboarding.sourceSeenAt,
      activatedAt: workspaceOnboarding.activatedAt,
    })
    .from(workspaceOnboarding)
    .where(gte(workspaceOnboarding.createdAt, since))
    .orderBy(asc(workspaceOnboarding.createdAt), asc(workspaceOnboarding.id));
}

const signalColumns = {
  first_value: "firstValueAt",
  source_seen: "sourceSeenAt",
  activated: "activatedAt",
} as const;

/**
 * #1414 (ADR-0174): marks a signal given (or the first usable source seen), once: `true` only for the caller that
 * marked it, who then emits it.
 */
export async function markOnboardingSignal(
  db: Db,
  scope: WorkspaceScope,
  input: { signal: keyof typeof signalColumns; now: Date },
): Promise<boolean> {
  const field = signalColumns[input.signal];
  const rows = await db
    .update(workspaceOnboarding)
    .set({ [field]: input.now })
    .where(and(inWorkspace(workspaceOnboarding.workspaceId, scope), isNull(workspaceOnboarding[field])))
    .returning({ id: workspaceOnboarding.id });
  return rows.length > 0;
}
