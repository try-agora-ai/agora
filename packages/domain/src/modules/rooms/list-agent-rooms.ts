import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { listRoomsOfAgent, type RoomView } from "./rooms.repo.ts";

/**
 * The Rooms an agent is in, for the confirmation of archiving it (#16, #17): by name, only those the person is an
 * active member of, and how many others there are, which the person learns only as a number. #757: those where it is
 * suspended too, marked.
 */
export async function listAgentRooms(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  agentId: string,
): Promise<
  Result<{ rooms: Array<RoomView & { suspended: boolean }>; otherRooms: number }, { code: "agent_not_found" }>
> {
  if ((await findAgentSummaries(deps.db, auth, [agentId])).get(agentId)?.origin !== "workspace")
    return err({ code: "agent_not_found" });
  const rooms = await listRoomsOfAgent(deps.db, auth, agentId);
  return ok({
    rooms: rooms
      .filter((room) => room.visible)
      .map(({ id, name, createdAt, suspended }) => ({ id, name, createdAt, suspended })),
    otherRooms: rooms.filter((room) => !room.visible).length,
  });
}
