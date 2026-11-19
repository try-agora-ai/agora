import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canSeePersonPhoto } from "../policy/index.ts";
import { findPhotoInWorkspace, type PersonPhoto, photoVersionOf } from "./person-photo.repo.ts";

// ADR-0137 (#1203): the photo of a person's Google or Microsoft profile, copied at sign-in and served by the Ágora.

/** The person's photo for the caller, or undefined when there is none or the policy hides it (the route answers 404). */
export async function findPersonPhoto(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  userId: string,
): Promise<(PersonPhoto & { version: string }) | undefined> {
  const row = await findPhotoInWorkspace(deps.db, auth, userId);
  // The query reads only rows with a photo; the check narrows the nullable columns.
  if (!row || row.mediaType === null || row.content === null) return undefined;
  if (!canSeePersonPhoto(auth, { workspaceId: row.workspaceId })) return undefined;
  return { mediaType: row.mediaType, content: row.content, version: photoVersionOf(row.updatedAt) };
}
