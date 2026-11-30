import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import { findAgentSummaries, holdAgentRow } from "../agents/index.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canAddAgentToRoom, canChangeRoomMembers, canSeeAgent, missingCollections } from "../policy/index.ts";
import { appendCollectionEvents } from "./agent-collection-events.ts";
import type { AgentKnowledge, WithAgentKnowledge } from "./agent-knowledge.ts";
import { appendEvent } from "./append-event.ts";
import type { NamedCollection } from "./entry-access.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { logRoomAgentChange, type RoomAgentRefusal, type RoomAgentResult } from "./room-agent-change.ts";
import { claimTeamLead, findRoomAgentStatus, incrementPermissionsVersion, insertRoomAgent } from "./rooms.repo.ts";

type Entering = Awaited<ReturnType<AgentKnowledge["holdEntering"]>>;

type AddRoomAgentError = Extract<
  RoomAgentRefusal,
  {
    code:
      | "room_not_found"
      | "not_room_admin"
      | "agent_not_found"
      | "agent_archived"
      | "agent_already_in_room"
      | "room_archived"
      | "members_without_access"
      | "event_id_conflict";
  }
>;

/**
 * An admin of the Room puts an agent of the workspace's catalog in it (#17): only then can the Room mention it. The
 * link and the `agent.added` event are written in one transaction, under the Room's lock. The agent is read there
 * too: one of another workspace is not found, and one archived is refused. Nothing runs: adding is not mentioning.
 * #754 (ADR-0082): the agent brings the Collections it knows (`canAddAgentToRoom`): a `collection.added` with its id
 * for each, after `agent.added`, in the same transaction; each Collection the Room did not have adds one to the version
 * of its permissions. Locks in the order of ADR-0026: the workspace's row, the Room's, the Collections' by id. The
 * announcement of `agent.added` covers the events after it: whoever follows the Room reads all it has not delivered.
 */
export async function addRoomAgent(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger"> & WithAgentKnowledge,
  auth: AuthContext,
  input: { roomId: string; eventId: string; agentId: string },
): Promise<RoomAgentResult<AddRoomAgentError>> {
  const change = { roomId: input.roomId, agentId: input.agentId, type: "agent.added" as const };
  // A person outside the Room learns nothing about it, not even that it exists.
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  // For the event's name; whether the agent can be added is read again below, under the Room's lock.
  const name = (await findAgentSummaries(deps.db, auth, [input.agentId])).get(input.agentId)?.name ?? "";
  // Held and decided under the Room's lock, in `authorize`; written in `change`, which runs only after it allowed.
  let entering!: Entering;
  // What the agent brings, written after `agent.added`.
  const brought: Array<NamedCollection & { permissionsVersion?: number }> = [];

  const outcome = await appendEvent<AddRoomAgentError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "agent.added",
      author: { type: "user", id: auth.userId },
      payload: { agentId: input.agentId, name },
    },
    {
      // ADR-0026: the workspace's row before the Room's, so the roles read below stay as read; #757, then the agent's,
      // so a change of its knowledge in progress finishes first or waits for this entry.
      before: async (tx) => {
        await holdActiveRole(tx, auth, auth.userId);
        await holdAgentRow(tx, auth, input.agentId);
      },
      // ADR-0030: the permission comes first under the lock, so a resend reaches only who may still add the agent.
      // A resend finds its Collections in the Room already: they ask nothing more of its members.
      authorize: async (tx) => {
        const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
        if (!access.ok) return access;
        // ADR-0135: no agent enters a direct message between two people, which answers as no Room would.
        if (!canChangeRoomMembers(auth, access.value)) return err({ code: "room_not_found" });
        entering = await deps.agentKnowledge.holdEntering(tx, auth, input);
        const decision = canAddAgentToRoom(auth, access.value, entering, entering);
        if (!decision.allowed && decision.reason === "not_room_admin") return err({ code: "not_room_admin" });
        // #439: the archived Room before what its members lack, which is the Room's state and not the person's.
        if (access.value.archived) return err({ code: "room_archived" });
        // #945: an agent the person does not see is one that does not exist for them. As an admin of the Room they are
        // an active member of it, with their own facts among the members'; so the refusal below names to them only
        // Collections they read (ADR-0082), and none goes uncounted.
        const adder = entering.activeMembers.find((member) => member.userId === auth.userId);
        const known = entering.collections.map((collection) => collection.collectionId);
        if (!adder || !canSeeAgent(adder, known)) return err({ code: "agent_not_found" });
        if (decision.allowed) return ok(undefined);
        // Only those who lack one have any missing: the others read every new Collection.
        const lacking = new Set(
          entering.activeMembers.flatMap((member) => missingCollections(member, entering.newCollectionIds)),
        );
        const collections = entering.collections.filter((collection) => lacking.has(collection.collectionId));
        return err({
          code: "members_without_access",
          userIds: decision.userIds,
          collections,
          hiddenCollectionCount: 0,
        });
      },
      change: async (tx) => {
        const agent = (await findAgentSummaries(tx, auth, [input.agentId])).get(input.agentId);
        if (agent?.origin !== "workspace") return err({ code: "agent_not_found" });
        if (agent.archived) return err({ code: "agent_archived" });
        // #757: a suspended agent is in the Room too.
        if ((await findRoomAgentStatus(tx, auth, input.roomId, input.agentId)) !== undefined) {
          return err({ code: "agent_already_in_room" });
        }
        const now = deps.clock.now();
        await insertRoomAgent(tx, auth, {
          id: uuidv7(now),
          roomId: input.roomId,
          agentId: input.agentId,
          createdAt: now,
        });
        // #1410 (ADR-0175): the lead of a team Room is an agent that entered it, never one refused at the door.
        await claimTeamLead(tx, auth, input.roomId, input.agentId);
        const collectionIds = entering.collections.map((collection) => collection.collectionId);
        await deps.agentKnowledge.bring(tx, auth, { roomId: input.roomId, agentId: input.agentId, collectionIds, now });
        for (const collection of entering.collections) {
          // Only a Collection the Room did not have widens its permissions (#301).
          const widens = entering.newCollectionIds.includes(collection.collectionId);
          brought.push(
            widens
              ? { ...collection, permissionsVersion: await incrementPermissionsVersion(tx, auth, input.roomId) }
              : collection,
          );
        }
        return ok(undefined);
      },
      after: (tx) => appendCollectionEvents(tx, deps, auth, "collection.added", input, brought),
    },
  );
  logRoomAgentChange(deps, auth, change, outcome);
  return outcome;
}
