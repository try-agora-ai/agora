import type { Deps } from "../deps.ts";
import { findFileBlobKey } from "./files.repo.ts";

/** #250: how long the address of a file lasts: enough to open it from a click, short enough to stay with who clicked. */
const URL_LIFETIME_SECONDS = 300;

/** An address that downloads the file of the workspace as it was sent, until `expiresAt`; none for an unknown file. */
export async function fileUrl(
  deps: Pick<Deps, "db" | "blobs" | "clock">,
  input: { workspaceId: string; fileId: string },
): Promise<{ url: string; expiresAt: Date } | undefined> {
  const blobKey = await findFileBlobKey(deps.db, input.workspaceId, input.fileId);
  if (blobKey === undefined) return undefined;
  const now = deps.clock.now();
  const url = await deps.blobs.temporaryUrl(blobKey, { now, expiresInSeconds: URL_LIFETIME_SECONDS });
  return { url, expiresAt: new Date(now.getTime() + URL_LIFETIME_SECONDS * 1000) };
}
