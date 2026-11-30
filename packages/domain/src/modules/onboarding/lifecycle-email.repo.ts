import { and, eq } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { type LifecycleEmailKind, type LifecycleEmailOutcome, lifecycleEmail } from "./onboarding.schema.ts";

// The only functions that touch `lifecycle_email`. Each one is limited to the caller's workspace.

/**
 * ADR-0174: claims the email of `kind` to the Owner `userId`, once: `true` only for the caller that wrote the row, who
 * then sends it. The unique index decides, also under two sweeps at once.
 */
export async function claimLifecycleEmail(
  db: Db | Tx,
  scope: WorkspaceScope,
  input: { kind: LifecycleEmailKind; userId: string; now: Date },
): Promise<boolean> {
  const rows = await db
    .insert(lifecycleEmail)
    .values({
      id: uuidv7(input.now),
      workspaceId: scope.workspaceId,
      userId: input.userId,
      kind: input.kind,
      createdAt: input.now,
    })
    .onConflictDoNothing({ target: [lifecycleEmail.workspaceId, lifecycleEmail.kind, lifecycleEmail.userId] })
    .returning({ id: lifecycleEmail.id });
  return rows.length > 0;
}

/** What came of the email the caller claimed. */
export async function recordLifecycleEmailOutcome(
  db: Db,
  scope: WorkspaceScope,
  input: { kind: LifecycleEmailKind; userId: string; outcome: LifecycleEmailOutcome },
): Promise<void> {
  await db
    .update(lifecycleEmail)
    .set({ outcome: input.outcome })
    .where(
      and(
        inWorkspace(lifecycleEmail.workspaceId, scope),
        eq(lifecycleEmail.kind, input.kind),
        eq(lifecycleEmail.userId, input.userId),
      ),
    );
}
