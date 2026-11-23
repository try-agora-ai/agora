import { fromPublicId, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { nameBasedUuid } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNames } from "../identity/index.ts";
import { canBeHeardInCall } from "../policy/index.ts";
import { appendEvent, findMembership } from "../rooms/index.ts";
import { callRoomName } from "./call-room.ts";
import { starterOf } from "./call-view.ts";
import { dangerouslyFindCallById, dangerouslyListActiveInternalCalls, listCallAgents } from "./calls.repo.ts";

// #1216 (ADR-0140): the API's side of the call's voice bridge, the service that brings the agents of a call inside a
// Room into its room of the media server and hears each person there on their own track. The bridge has no session
// and no database: its token (checked by the route) lets it see every call inside a Room, by id, and nothing else.

/** How long an agent's join token admits: only to connect; an agent in keeps its place after it expires. */
const AGENT_TOKEN_TTL_SECONDS = 300;

type BridgeDeps = Pick<Deps, "db" | "logger" | "callMedia">;
type CallNotFound = { code: "call_not_found" };

/** The calls the bridge should be in now: every call inside a Room that is going on. Empty with the calls off. */
export async function listBridgeCalls(deps: BridgeDeps): Promise<string[]> {
  if (deps.callMedia === undefined) return [];
  return dangerouslyListActiveInternalCalls(deps.db);
}

/** An active call inside a Room by its id, with who started it (whose access reads the Room); else null. */
async function activeInternalCall(deps: Pick<Deps, "db">, callId: string) {
  const found = await dangerouslyFindCallById(deps.db, callId);
  if (found?.platform !== "livekit" || found.state !== "active") return null;
  const auth = await starterOf(deps.db, { workspaceId: found.workspaceId }, found);
  return auth === null ? null : { call: found, auth };
}

/**
 * The bridge joins a call: where the media server is, and a join token for each agent of the call, as its own
 * `agent_…` with its name (`kind = agent`). Not found for a call that ended, a Meet call, or no call.
 */
export async function joinCallAsBridge(
  deps: BridgeDeps,
  callId: string,
): Promise<
  Result<{ url: string; room: string; agents: Array<{ agentId: string; name: string; token: string }> }, CallNotFound>
> {
  const media = deps.callMedia;
  if (media === undefined) return err({ code: "call_not_found" });
  const found = await activeInternalCall(deps, callId);
  if (found === null) return err({ code: "call_not_found" });
  const callAgents = await listCallAgents(deps.db, found.auth, callId);
  const names = await findAgentSummaries(
    deps.db,
    found.auth,
    callAgents.map((one) => one.agentId),
  );
  const room = callRoomName(callId);
  const agents = await Promise.all(
    callAgents.map(async (one) => {
      const name = names.get(one.agentId)?.name ?? "Agent";
      const token = await media.joinToken({
        room,
        identity: toPublicId("agent", one.agentId),
        name,
        kind: "agent",
        ttlSeconds: AGENT_TOKEN_TTL_SECONDS,
      });
      return { agentId: one.agentId, name, token };
    }),
  );
  deps.logger.info("call bridge joined", { callId: toPublicId("call", callId), agents: agents.length });
  return ok({ url: media.url, room, agents });
}

/**
 * A turn a person spoke in the call, as the bridge heard it on their own track: a `call.utterance` of the Room,
 * written by the system with the speaker's `user_…` and name. Who spoke comes from the track's identity, which only
 * our join token gives, so it is not guessed from a name. Someone who is no longer an active member of the Room is
 * not written (null), decided under the Room's lock. The same turn sent again finds the line it already wrote.
 */
export async function receiveBridgeUtterance(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "callMedia">,
  input: { callId: string; speaker: string; key: string; text: string; durationMs: number },
): Promise<Result<{ seq: number } | null, CallNotFound>> {
  if (deps.callMedia === undefined) return err({ code: "call_not_found" });
  const found = await activeInternalCall(deps, input.callId);
  if (found === null) return err({ code: "call_not_found" });
  const ids = { callId: toPublicId("call", input.callId) };
  const userId = fromPublicId("user", input.speaker);
  const dropped = () => {
    deps.logger.info("call utterance dropped", { ...ids, reason: "not_a_member" });
    return ok(null);
  };
  if (userId === undefined) return dropped();
  const name = (await findPeopleNames(deps.db, found.auth, [userId])).get(userId) ?? "Member";
  const appended = await appendEvent<{ code: "not_a_member" }>(
    deps,
    found.auth,
    {
      roomId: found.call.roomId,
      eventId: nameBasedUuid(`call.utterance:${input.callId}:${input.key}`),
      type: "call.utterance",
      author: { type: "system" },
      payload: { callId: input.callId, speaker: { name, userId }, text: input.text, durationMs: input.durationMs },
    },
    {
      // Under the Room's lock: a member removed before it is not heard after their removal.
      authorize: async (tx) => {
        const membership = await findMembership(tx, found.auth, found.call.roomId, userId);
        return canBeHeardInCall({ membership }) ? ok(undefined) : err({ code: "not_a_member" as const });
      },
    },
  );
  if (!appended.ok && appended.error.code === "not_a_member") return dropped();
  if (!appended.ok) throw new Error(`A call utterance was not written (${appended.error.code})`);
  return ok({ seq: appended.value.event.seq });
}
