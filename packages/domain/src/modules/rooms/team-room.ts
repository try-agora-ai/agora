import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveMembership } from "../identity/index.ts";
import { canJoin } from "../policy/index.ts";
import { checkRoomName } from "./room-name.ts";
import { findActiveTeamRoom, insertMember, insertTeamRoom } from "./rooms.repo.ts";

type OpenTeamRoomError = { code: "not_in_workspace" };

/**
 * #1410 (ADR-0175): the team's Room of a template, written once per workspace while active. The first call writes it,
 * marked with the template and its lead agent, and makes the caller its admin, in one transaction, as `createRoom`
 * does; any later call, or one at the same time, finds that Room by the template, whatever its name now, and leaves it
 * as it is: who is in it and who leads it are its admins' from then on. `created` says which.
 */
export async function openTeamRoom(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { teamTemplate: string; name: string; leadAgentId: string | null },
): Promise<Result<{ roomId: string; created: boolean }, OpenTeamRoomError>> {
  const existing = await findActiveTeamRoom(deps.db, auth, input.teamTemplate);
  if (existing) return ok({ roomId: existing.id, created: false });
  const checked = checkRoomName(input.name);
  if (!checked.ok) throw new Error(`A team template has an invalid Room name: ${checked.error.code}`);

  const now = deps.clock.now();
  const opened = await deps.db.transaction(
    async (tx): Promise<Result<{ roomId: string; created: boolean }, OpenTeamRoomError>> => {
      const inWorkspace = await holdActiveMembership(tx, auth, auth.userId);
      // Every entry into a Room goes through canJoin (#14), as in `createRoom`.
      const entry = canJoin(
        {
          workspaceId: inWorkspace ? auth.workspaceId : null,
          membership: null,
          access: { role: inWorkspace ? auth.role : null, grantedCollectionIds: [] },
        },
        { workspaceId: auth.workspaceId, entryRequirement: [] },
      );
      if (!entry.allowed && entry.reason === "not_in_workspace") return err({ code: "not_in_workspace" });
      if (!entry.allowed) throw new Error(`The creator of a team Room cannot join it: ${entry.reason}`);
      const roomId = uuidv7(now);
      const inserted = await insertTeamRoom(tx, auth, {
        id: roomId,
        name: checked.value,
        createdAt: now,
        teamTemplate: input.teamTemplate,
        leadAgentId: input.leadAgentId,
      });
      if (!inserted) {
        // Another click wrote it first; the unique index waited for its commit, so this statement reads it.
        const winner = await findActiveTeamRoom(tx, auth, input.teamTemplate);
        if (!winner) throw new Error("A team Room conflicted but none is active");
        return ok({ roomId: winner.id, created: false });
      }
      await insertMember(tx, auth, {
        id: uuidv7(now),
        roomId,
        userId: auth.userId,
        role: "admin",
        status: "active",
        createdAt: now,
      });
      return ok({ roomId, created: true });
    },
  );
  if (opened.ok && opened.value.created) {
    // The same counter as `createRoom`'s; the name is Room content and stays out (ADR-0014).
    deps.logger.info("room created", {
      roomId: toPublicId("room", opened.value.roomId),
      workspaceId: toPublicId("workspace", auth.workspaceId),
      userId: toPublicId("user", auth.userId),
    });
  }
  return opened;
}
