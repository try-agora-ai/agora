import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { canSeePersonPhoto } from "../policy/index.ts";
import { findPhotoInWorkspace, findPhotoTimes, type PersonPhoto } from "./person-photo.repo.ts";

// ADR-0137 (#1203): the photo of a person's Google or Microsoft profile, copied at sign-in and served by the Ágora.

/** The moment the photo was stored, as the web puts it in the photo's address, so a new photo is a new address. */
const versionOf = (at: Date) => String(at.getTime());

/** The person's photo for the caller, or undefined when there is none or the policy hides it (the route answers 404). */
export async function findPersonPhoto(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  userId: string,
): Promise<(PersonPhoto & { version: string }) | undefined> {
  const row = await findPhotoInWorkspace(deps.db, auth, userId);
  if (!row || !canSeePersonPhoto(auth, { workspaceId: row.workspaceId })) return undefined;
  return { mediaType: row.mediaType, content: row.content, version: versionOf(row.updatedAt) };
}

/** The version of the photo of each person of the caller's workspace among `userIds`; one without a photo is left out. */
export async function findPhotoVersions(
  db: Db | Tx,
  auth: WorkspaceScope,
  userIds: string[],
): Promise<Map<string, string>> {
  const times = await findPhotoTimes(db, auth, userIds);
  return new Map([...times].map(([userId, at]) => [userId, versionOf(at)]));
}
