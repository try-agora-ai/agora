import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRoles, holdActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { insertAccessEntry } from "../rooms/index.ts";
import { type CollectionItemInput, type ItemRefusal, resolveItems } from "./collection-items.ts";
import { type CollectionView, toCollectionView } from "./collection-view.ts";
import { insertGrant } from "./grants.repo.ts";
import type { GroupNotFound } from "./group-access.ts";
import { grantNewCollectionToGroups, holdGroupsForNewCollection } from "./group-grants.ts";
import { insertCollection, insertItems, isCollectionNameConflict, isCollectionNameTaken } from "./library.repo.ts";
import { logCollectionChange } from "./library-log.ts";

type CreateCollectionError =
  | { code: "forbidden" }
  | { code: "collection_name_taken" }
  | ItemRefusal
  | GroupNotFound
  | { code: "person_not_found" };

/**
 * An Owner creates a Collection with a name and the items they chose (#245). `name` comes already in the format of
 * the contract (trimmed, within the limits). #1409: a restricted one can be given to groups and people in the same
 * step.
 */
export async function createCollection(
  deps: Pick<Deps, "db" | "clock" | "logger" | "libraryIndex">,
  auth: AuthContext,
  input: {
    name: string;
    items: CollectionItemInput[];
    description?: string | undefined;
    audience?: "open" | "restricted" | undefined;
    /** #1409: groups that read it from its creation; the contract takes them only for a restricted one. */
    groupIds?: string[] | undefined;
    /** #1409: people of the workspace who read it from its creation, each with a grant of their own. */
    userIds?: string[] | undefined;
  },
): Promise<Result<CollectionView, CreateCollectionError>> {
  // A person who cannot create learns it before the Core is asked about the items.
  if (!canManageLibrary(auth)) return err({ code: "forbidden" });
  const items = await resolveItems(deps, auth, input.items);
  if (!items.ok) return items;
  const description = input.description ?? "";
  const audience = input.audience ?? "restricted";
  const now = deps.clock.now();
  const id = uuidv7(now);
  try {
    const outcome = await deps.db.transaction(async (tx) => {
      // The role as it is now, under the workspace row (ADR-0026): the session's may be from before a demotion.
      const role = await holdActiveRole(tx, auth, auth.userId);
      if (!role || !canManageLibrary({ role })) return err({ code: "forbidden" as const });
      // A readable answer; the unique index is what guarantees it under concurrency.
      if (await isCollectionNameTaken(tx, auth, input.name)) return err({ code: "collection_name_taken" as const });
      const groups = await holdGroupsForNewCollection(tx, auth, input.groupIds ?? []);
      if (!groups.ok) return groups;
      // The workspace row is held (`holdActiveRole`), so a removal of one of them finished before this read.
      const userIds = [...new Set(input.userIds ?? [])];
      const active = await findActiveRoles(tx, auth, userIds);
      if (userIds.some((userId) => !active.has(userId))) return err({ code: "person_not_found" as const });
      await insertCollection(tx, auth, { id, name: input.name, description, audience, now });
      await insertItems(
        tx,
        auth,
        id,
        items.value.map((item) => ({ ...item, id: uuidv7(now) })),
        now,
      );
      await grantNewCollectionToGroups(tx, auth, { collectionId: id, groupIds: groups.value, now });
      // As `grantAccess` writes a person's grant; a Collection created now is in no Room to bring anyone back to.
      for (const userId of userIds) {
        await insertGrant(tx, auth, { id: uuidv7(now), collectionId: id, userId, now });
        await insertAccessEntry(tx, auth, {
          id: uuidv7(now),
          type: "access.granted",
          collectionId: id,
          subjectId: userId,
          createdAt: now,
        });
      }
      return ok(
        toCollectionView(
          { id, name: input.name, description, audience, createdAt: now, isCompany: false },
          items.value,
          role,
        ),
      );
    });
    if (outcome.ok) logCollectionChange(deps, auth, "create", { collectionId: id, items: items.value.length });
    return outcome;
  } catch (error) {
    if (isCollectionNameConflict(error)) return err({ code: "collection_name_taken" });
    throw error;
  }
}
