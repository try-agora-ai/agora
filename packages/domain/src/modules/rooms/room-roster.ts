import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNames } from "../identity/index.ts";
import { findRoomName, listMembers, listRoomAgentIds } from "./rooms.repo.ts";

/** A Room as a run of it is told where it is (#315): its name and who is in it now, by name, sorted. */
export type RoomRoster = { name: string; people: string[]; agents: string[] };

// The order people joined in is the same instant for many (a workspace's default Room); a name's is stable.
const byName = (a: string, b: string) => a.localeCompare(b, "en");

/**
 * The Room's name and the names of its active members and agents. It decides no access: the run that reads it was
 * already allowed to answer in the Room (`runMayAnswer`). None when the Room is not of the caller's workspace.
 */
export async function findRoomRoster(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  roomId: string,
): Promise<RoomRoster | undefined> {
  const name = await findRoomName(deps.db, auth, roomId);
  if (name === undefined) return undefined;
  const memberIds = (await listMembers(deps.db, auth, roomId)).map((member) => member.userId);
  const people = await findPeopleNames(deps.db, auth, memberIds);
  const agentIds = await listRoomAgentIds(deps.db, auth, roomId);
  const agents = await findAgentSummaries(deps.db, auth, agentIds);
  return {
    name,
    people: memberIds.flatMap((id) => people.get(id) ?? []).sort(byName),
    agents: agentIds.flatMap((id) => agents.get(id)?.name ?? []).sort(byName),
  };
}
