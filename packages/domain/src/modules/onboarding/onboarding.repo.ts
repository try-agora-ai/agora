import { and, isNull } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { workspaceOnboarding } from "./onboarding.schema.ts";

// The only functions that touch `workspace_onboarding`. Each one is limited to the caller's workspace.

export type OnboardingRecord = {
  companyDescription: string | null;
  companyAnsweredAt: Date | null;
  teamTemplate: string | null;
  inviteStepDoneAt: Date | null;
  checklistDismissedAt: Date | null;
};

const columns = {
  companyDescription: workspaceOnboarding.companyDescription,
  companyAnsweredAt: workspaceOnboarding.companyAnsweredAt,
  teamTemplate: workspaceOnboarding.teamTemplate,
  inviteStepDoneAt: workspaceOnboarding.inviteStepDoneAt,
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
  companyAnsweredAt: Date;
  inviteStepDoneAt: Date;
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

/** The first template applied is the team's; a second one adds agents without changing what the step recorded. */
export async function recordTeamTemplate(db: Db | Tx, auth: AuthContext, templateId: string, now: Date): Promise<void> {
  await db
    .update(workspaceOnboarding)
    .set({ teamTemplate: templateId, teamChosenAt: now })
    .where(and(inWorkspace(workspaceOnboarding.workspaceId, auth), isNull(workspaceOnboarding.teamTemplate)));
}
