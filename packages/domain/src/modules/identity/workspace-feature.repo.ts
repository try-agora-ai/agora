import { and, eq, sql } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import type { WorkspaceFeature } from "../policy/index.ts";
import { workspace, workspaceFeature } from "./identity.schema.ts";

/** Whether the workspace exists, holding its row `FOR SHARE` so it is not deleted before the transaction ends. */
export async function holdWorkspaceRow(tx: Tx, scope: WorkspaceScope): Promise<boolean> {
  const rows = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(inWorkspace(workspace.id, scope))
    .for("share");
  return rows.length > 0;
}

/** Turns `feature` on; `false` when it was already on, by the unique index. */
export async function insertWorkspaceFeature(
  tx: Tx,
  scope: WorkspaceScope,
  feature: WorkspaceFeature,
  now: Date,
): Promise<boolean> {
  const rows = await tx
    .insert(workspaceFeature)
    .values({ id: uuidv7(now), workspaceId: scope.workspaceId, feature, createdAt: now })
    .onConflictDoNothing({
      target: [workspaceFeature.workspaceId, workspaceFeature.feature],
      where: sql`${workspaceFeature.status} = 'enabled'`,
    })
    .returning({ id: workspaceFeature.id });
  return rows.length > 0;
}

/** Turns `feature` off by marking its row (ADR-0024); `false` when it was already off. */
export async function markWorkspaceFeatureOff(
  db: Db | Tx,
  scope: WorkspaceScope,
  feature: WorkspaceFeature,
  now: Date,
): Promise<boolean> {
  const rows = await db
    .update(workspaceFeature)
    .set({ status: "disabled", disabledAt: now })
    .where(
      and(
        inWorkspace(workspaceFeature.workspaceId, scope),
        eq(workspaceFeature.feature, feature),
        eq(workspaceFeature.status, "enabled"),
      ),
    )
    .returning({ id: workspaceFeature.id });
  return rows.length > 0;
}

/** The features turned on for the workspace, by name. */
export async function listWorkspaceFeatures(db: Db | Tx, scope: WorkspaceScope): Promise<WorkspaceFeature[]> {
  const rows = await db
    .select({ feature: workspaceFeature.feature })
    .from(workspaceFeature)
    .where(and(inWorkspace(workspaceFeature.workspaceId, scope), eq(workspaceFeature.status, "enabled")))
    .orderBy(workspaceFeature.feature);
  return rows.map((row) => row.feature);
}
