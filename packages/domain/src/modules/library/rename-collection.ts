import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { type ChangeRefusal, holdCollectionForChange } from "./collection-access.ts";
import { isCollectionNameConflict, isCollectionNameTaken, setCollectionName } from "./library.repo.ts";
import { logCollectionChange } from "./library-log.ts";

/** An Owner or maintainer edits a Collection's name and description (ADR-0101). The name stays unique among the active Collections of the workspace. */
export async function renameCollection(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  collectionId: string,
  name: string,
  description?: string,
): Promise<
  Result<{ renamed: boolean }, ChangeRefusal | { code: "collection_name_taken" } | { code: "company_collection_fixed" }>
> {
  try {
    const outcome = await deps.db.transaction(async (tx) => {
      const held = await holdCollectionForChange(tx, auth, collectionId);
      if (!held.ok) return held;
      if (held.value.name === name && (description === undefined || held.value.description === description))
        return ok({ renamed: false });
      // #946: like Dust's Company Data, the Company keeps its name; its description can still change.
      if (held.value.isCompany && held.value.name !== name) return err({ code: "company_collection_fixed" as const });
      if (await isCollectionNameTaken(tx, auth, name, collectionId)) {
        return err({ code: "collection_name_taken" as const });
      }
      await setCollectionName(tx, auth, collectionId, name, description);
      return ok({ renamed: true });
    });
    if (outcome.ok && outcome.value.renamed) logCollectionChange(deps, auth, "rename", { collectionId });
    return outcome;
  } catch (error) {
    if (isCollectionNameConflict(error)) return err({ code: "collection_name_taken" });
    throw error;
  }
}
