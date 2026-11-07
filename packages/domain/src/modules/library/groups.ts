import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole, holdActiveRole } from "../identity/index.ts";
import { canManageGroups } from "../policy/index.ts";
import {
  insertGroup,
  isGroupNameConflict,
  isGroupNameTaken,
  listGroupRecords,
  lockGroup,
  setGroupName,
} from "./groups.repo.ts";

type Forbidden = { code: "forbidden" };
type NameTaken = { code: "group_name_taken" };
type GroupNotFound = { code: "group_not_found" };

/** A group as Manage → People shows it (ADR-0105). */
export type GroupView = { id: string; name: string; createdAt: Date };

function logGroupChange(deps: Pick<Deps, "logger">, auth: AuthContext, msg: string, groupId: string) {
  // ADR-0014: ids only; a group's name, like a Collection's, stays out of the logs.
  deps.logger.info(msg, {
    groupId: toPublicId("group", groupId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
  });
}

/** The workspace's groups, by name, for whoever manages groups (ADR-0105). */
export async function listGroups(deps: Pick<Deps, "db">, auth: AuthContext): Promise<Result<GroupView[], Forbidden>> {
  if (!canManageGroups({ role: await findActiveRole(deps.db, auth, auth.userId) })) return err({ code: "forbidden" });
  return ok(await listGroupRecords(deps.db, auth));
}

/** An Owner names a new group, empty; `name` comes trimmed and within the contract's limits. */
export async function createGroup(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { name: string },
): Promise<Result<GroupView, Forbidden | NameTaken>> {
  const now = deps.clock.now();
  const id = uuidv7(now);
  try {
    const outcome = await deps.db.transaction(async (tx) => {
      if (!canManageGroups({ role: await holdActiveRole(tx, auth, auth.userId) }))
        return err({ code: "forbidden" as const });
      // A readable answer; the unique index is what guarantees it under concurrency.
      if (await isGroupNameTaken(tx, auth, input.name)) return err({ code: "group_name_taken" as const });
      await insertGroup(tx, auth, { id, name: input.name, now });
      return ok({ id, name: input.name, createdAt: now });
    });
    if (outcome.ok) logGroupChange(deps, auth, "group created", id);
    return outcome;
  } catch (error) {
    if (isGroupNameConflict(error)) return err({ code: "group_name_taken" });
    throw error;
  }
}

/** An Owner renames a group; the name stays unique among the workspace's active groups. */
export async function renameGroup(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { groupId: string; name: string },
): Promise<Result<{ renamed: boolean }, Forbidden | NameTaken | GroupNotFound>> {
  try {
    const outcome = await deps.db.transaction(async (tx) => {
      const role = await holdActiveRole(tx, auth, auth.userId);
      const group = await lockGroup(tx, auth, input.groupId);
      if (!group) return err({ code: "group_not_found" as const });
      if (!canManageGroups({ role })) return err({ code: "forbidden" as const });
      if (group.name === input.name) return ok({ renamed: false });
      if (await isGroupNameTaken(tx, auth, input.name, group.id)) return err({ code: "group_name_taken" as const });
      await setGroupName(tx, auth, group.id, input.name);
      return ok({ renamed: true });
    });
    if (outcome.ok && outcome.value.renamed) logGroupChange(deps, auth, "group renamed", input.groupId);
    return outcome;
  } catch (error) {
    if (isGroupNameConflict(error)) return err({ code: "group_name_taken" });
    throw error;
  }
}
