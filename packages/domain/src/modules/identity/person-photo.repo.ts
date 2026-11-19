import { and, eq, inArray, sql } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { type PhotoMediaType, userPhoto, workspaceMember } from "./identity.schema.ts";

/**
 * ADR-0137: the moment the photo was stored, as the web puts it in the photo's address, so a new photo is a new
 * address.
 */
export const photoVersionOf = (at: Date) => String(at.getTime());

export type PersonPhoto = { mediaType: PhotoMediaType; content: Uint8Array };

// Soft delete (ADR-0024): a removed person's photo is not read from the workspace they left.
const isActive = eq(workspaceMember.status, "active");

/**
 * ADR-0137: keeps the photo of the person's provider profile, replacing the one of their last sign-in. Across workspaces
 * on purpose: the login writes it for the person, before and whatever the workspace they act in.
 */
export async function dangerouslyStorePersonPhoto(db: Db, userId: string, photo: PersonPhoto, at: Date) {
  await db
    .insert(userPhoto)
    .values({ id: uuidv7(at), userId, ...photo, createdAt: at, updatedAt: at })
    // The active photo is replaced in place; one removed before stays, and this one is a new row (ADR-0024).
    .onConflictDoUpdate({
      target: userPhoto.userId,
      targetWhere: sql`${userPhoto.status} = 'active'`,
      set: { mediaType: photo.mediaType, content: photo.content, updatedAt: at },
    });
}

/**
 * ADR-0137: the provider has no photo of the person now, so the copy of an earlier one is not shown any more. The row is
 * marked `removed` with the date, never deleted (ADR-0024).
 */
export async function dangerouslyForgetPersonPhoto(db: Db, userId: string, at: Date) {
  await db
    .update(userPhoto)
    .set({ status: "removed", removedAt: at })
    .where(and(eq(userPhoto.userId, userId), hasPhoto));
}

/** The photo shown: a removed one is never read (ADR-0024). */
export const hasPhoto = eq(userPhoto.status, "active");

/** The person's photo with the workspace they are active in, if it is the caller's; undefined otherwise or with none. */
export async function findPhotoInWorkspace(db: Db | Tx, auth: WorkspaceScope, userId: string) {
  const [row] = await db
    .select({
      workspaceId: workspaceMember.workspaceId,
      mediaType: userPhoto.mediaType,
      content: userPhoto.content,
      updatedAt: userPhoto.updatedAt,
    })
    .from(userPhoto)
    .innerJoin(workspaceMember, eq(workspaceMember.userId, userPhoto.userId))
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), eq(userPhoto.userId, userId), isActive, hasPhoto))
    .limit(1);
  return row;
}

/** The photo version of each person of the caller's workspace among `userIds`; one without a photo is left out. */
export async function findPhotoVersions(
  db: Db | Tx,
  auth: WorkspaceScope,
  userIds: string[],
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({ userId: userPhoto.userId, updatedAt: userPhoto.updatedAt })
    .from(userPhoto)
    .innerJoin(workspaceMember, eq(workspaceMember.userId, userPhoto.userId))
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), inArray(userPhoto.userId, userIds), isActive, hasPhoto));
  return new Map(rows.map((row) => [row.userId, photoVersionOf(row.updatedAt)]));
}
