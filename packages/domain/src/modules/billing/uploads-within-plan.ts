import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uploadCollectionFile, uploadLibraryFile } from "../library/index.ts";
import { uploadAttachment } from "../rooms/index.ts";
import { allowsFileStorage } from "./storage-limits.ts";

// ADR-0159 (#1350): the three ways a workspace keeps a file, the Library, a Collection's own folder and a Room's
// attachment, each refused past the plan's limit of files kept (ADR-0147 counts all three). Here and not in the library
// and rooms modules, whose tables the billing module imports: they do not import billing back, and are handed the check,
// as `rewriteDraftWithCredits` hands the credits.

type Input<F extends (...args: never[]) => unknown, I extends number> = Omit<Parameters<F>[I], "allowsStorage">;

export async function uploadLibraryFileWithinPlan(
  deps: Parameters<typeof uploadLibraryFile>[0] & Pick<Deps, "billing">,
  auth: AuthContext,
  input: Input<typeof uploadLibraryFile, 2>,
) {
  return uploadLibraryFile(deps, auth, { ...input, allowsStorage: (bytes) => allowsFileStorage(deps, auth, bytes) });
}

export async function uploadCollectionFileWithinPlan(
  deps: Parameters<typeof uploadCollectionFile>[0] & Pick<Deps, "billing">,
  auth: AuthContext,
  collectionId: string,
  input: Input<typeof uploadCollectionFile, 3>,
) {
  return uploadCollectionFile(deps, auth, collectionId, {
    ...input,
    allowsStorage: (bytes) => allowsFileStorage(deps, auth, bytes),
  });
}

export async function uploadAttachmentWithinPlan(
  deps: Parameters<typeof uploadAttachment>[0] & Pick<Deps, "billing">,
  auth: AuthContext,
  input: Input<typeof uploadAttachment, 2>,
) {
  return uploadAttachment(deps, auth, { ...input, allowsStorage: (bytes) => allowsFileStorage(deps, auth, bytes) });
}
