import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { pushNotice } from "../notifications/index.ts";
import { canDecideApproval } from "../policy/index.ts";
import { listActiveRoomMembers, listActiveRoomsOfCaller } from "../rooms/index.ts";

/**
 * ADR-0124: after an approval was asked for, a browser notification to who it waits on: the person who asked for the
 * run ("Atlas is waiting on you in #weekly-sync"), and every other active member who may decide it ("Atlas needs your
 * approval in #weekly-sync"). The agent's name and the Room's, never the request. After the commit; `auth` is who
 * asked for the run, as the run acts for them.
 */
export async function pushApprovalRequest(
  deps: Pick<Deps, "db" | "redis" | "logger" | "clock"> & { webPush?: Deps["webPush"] },
  auth: AuthContext,
  input: { roomId: string; agentId: string; kind: "write" | "account"; personalTool: boolean },
): Promise<void> {
  if (!deps.webPush) return;
  const [members, agents, rooms] = await Promise.all([
    listActiveRoomMembers(deps.db, auth, input.roomId),
    findAgentSummaries(deps.db, auth, [input.agentId]),
    listActiveRoomsOfCaller(deps.db, auth),
  ]);
  const room = rooms.find((each) => each.id === input.roomId);
  const notice = {
    actorName: agents.get(input.agentId)?.name ?? "An agent",
    roomId: input.roomId,
    roomName: room && !room.personal ? room.name : null,
  };
  const write = { accountOwner: input.personalTool ? auth.userId : null, kind: input.kind };
  const deciders = members
    .filter(
      (member) =>
        member.userId !== auth.userId &&
        canDecideApproval(
          { type: "user", userId: member.userId },
          { membership: { role: member.role, status: "active" } },
          write,
        ),
    )
    .map((member) => member.userId);
  const waitsOnRequester = members.some((member) => member.userId === auth.userId);
  await Promise.all([
    pushNotice(deps, auth, deciders, { ...notice, kind: "approval" }),
    waitsOnRequester ? pushNotice(deps, auth, [auth.userId], { ...notice, kind: "agent_waiting" }) : 0,
  ]);
}
