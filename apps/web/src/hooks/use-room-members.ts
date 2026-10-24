import type { AgentResponse, MeResponse, RoomEvent, RoomResponse } from "@agora/contracts";
import { useCallback, useMemo, useRef, useState } from "react";
import type { MemberAction } from "@/components/agora/member-row.tsx";
import {
  type ApiClient,
  type ApiFailure,
  addRoomAgent,
  addRoomMember,
  changeMemberRole,
  fetchAgents,
  fetchRoomCandidates,
  removeRoomAgent,
  removeRoomMember,
} from "@/lib/api.ts";
import { agentsAfter, membersAfter, type OpenedMember } from "@/lib/room-members.ts";

type Member = RoomResponse["members"][number];
type Agent = RoomResponse["agents"][number];
/** The Room as opened; one read before #17 has no agents, and one before #310 no member status. */
type OpenedRoom = Omit<RoomResponse, "agents" | "members"> & { agents?: Agent[]; members: OpenedMember[] };
/** A destructive change waiting for the person to confirm it. */
type Confirming = { action: "remove" | "leave"; member: Member };

type Options = {
  client: ApiClient;
  room: OpenedRoom;
  user: MeResponse["user"];
  /** The Room's log as this tab knows it, and how an event the API answered with joins it. */
  log: { events: RoomEvent[]; record: (event: RoomEvent) => void };
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The person left the Room. */
  onLeft: () => void;
};

/**
 * Who is in the Room and the changes an admin, or a member leaving, makes to it (#14): the members follow the log
 * in seq order, each change answers with its event, and a change left without an answer is tried again with the
 * same `eventId`.
 */
export function useRoomMembers({ client, room, user, log, failureText, onSignedOut, onLeft }: Options) {
  const [busy, setBusy] = useState<string | null>(null);
  const [busyAgent, setBusyAgent] = useState<string | null>(null);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  // The agent whose removal waits for the admin to confirm it (pen.dev: Room / Members / Remove an agent).
  const [removingAgent, setRemovingAgent] = useState<Agent | null>(null);
  const [removeAgentError, setRemoveAgentError] = useState<string | null>(null);
  // The eventId of each change of members whose last attempt got no definite answer, by action and person.
  const uncertain = useRef(new Map<string, string>());
  // Read through a ref, so a new callback from the parent does not reload the candidates.
  const signedOutRef = useRef(onSignedOut);
  signedOutRef.current = onSignedOut;

  const members = useMemo(() => membersAfter(room.members, log.events), [room.members, log.events]);
  const openedAgents = room.agents;
  const agents = useMemo(() => agentsAfter(openedAgents ?? [], log.events), [openedAgents, log.events]);
  const isAdmin = members.some((member) => member.userId === user.id && member.role === "admin");

  const failureOf = (failure: Exclude<ApiFailure, "unauthenticated"> | "not_found") =>
    failure === "not_found" ? "Room not found." : failureText(failure);

  const loadCandidates = useCallback(async () => {
    const result = await fetchRoomCandidates(client, room.id);
    if (result.ok) return result.value.people;
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      signedOutRef.current();
      return "Your session ended.";
    }
    return failureText(result.failure);
  }, [client, room.id, failureText]);

  /**
   * Sends a change of members with the `eventId` of its earlier attempt, if that one ended without a definite
   * answer: the change may have been stored, and the same `eventId` gets the stored event back instead of a refusal.
   * A definite answer, stored or refused, frees the id; the next attempt is a new change.
   */
  async function attempt<T extends { ok: true } | { ok: false; failure: string }>(
    key: string,
    send: (eventId: string) => Promise<T>,
  ): Promise<T> {
    const eventId = uncertain.current.get(key) ?? crypto.randomUUID();
    uncertain.current.set(key, eventId);
    const result = await send(eventId);
    if (result.ok || (result.failure !== "unreachable" && result.failure !== "unexpected")) {
      uncertain.current.delete(key);
    }
    return result;
  }

  /** Adds one person; resolves with what to show when they were not added, or `null`. */
  async function addPerson(userId: string): Promise<string | null> {
    const result = await attempt(`add:${userId}`, (eventId) => addRoomMember(client, room.id, { eventId, userId }));
    if (result.ok) {
      log.record(result.value);
      return null;
    }
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return failureOf(result.failure);
  }

  /** "Add agent" (#17): the catalog's active agents not in the Room, or the message to show. */
  const loadAgentCandidates = useCallback(async (): Promise<AgentResponse[] | string> => {
    const result = await fetchAgents(client);
    if (result.ok) {
      const inRoom = new Set(agents.map((agent) => agent.agentId));
      return result.value.agents.filter((agent) => !agent.archived && !inRoom.has(agent.id));
    }
    if (result.failure === "unauthenticated") {
      signedOutRef.current();
      return "Your session ended.";
    }
    return failureText(result.failure);
  }, [client, agents, failureText]);

  /** Adds one agent; resolves with what to show when it was not added, or `null`. */
  async function addAgent(agentId: string): Promise<string | null> {
    const result = await attempt(`add-agent:${agentId}`, (eventId) =>
      addRoomAgent(client, room.id, { eventId, agentId }),
    );
    if (result.ok) {
      log.record(result.value);
      return null;
    }
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return failureOf(result.failure);
  }

  /** "Remove from Room" on an agent: it waits for the confirmation. */
  function removeAgent(agent: Agent) {
    setMemberError(null);
    setRemoveAgentError(null);
    setRemovingAgent(agent);
  }

  /** The removal confirmed; a failure stays in the confirmation, which can be tried again. */
  async function confirmRemoveAgent() {
    if (!removingAgent) return;
    const agent = removingAgent;
    setBusyAgent(agent.agentId);
    const result = await attempt(`remove-agent:${agent.agentId}`, (eventId) =>
      removeRoomAgent(client, room.id, agent.agentId, { eventId }),
    );
    setBusyAgent(null);
    if (result.ok) {
      log.record(result.value);
      setRemovingAgent(null);
      return;
    }
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return;
    }
    setRemoveAgentError(result.failure === "refused" ? result.message : failureOf(result.failure));
  }

  /** Runs a change of members; resolves with what to show when it was refused, or `null`. */
  async function runAction(action: MemberAction, member: Member): Promise<string | null> {
    const result = await attempt(`${action}:${member.userId}`, (eventId) =>
      action === "make-admin" || action === "remove-admin-role"
        ? changeMemberRole(client, room.id, member.userId, {
            eventId,
            role: action === "make-admin" ? "admin" : "member",
          })
        : removeRoomMember(client, room.id, member.userId, { eventId }),
    );
    if (result.ok) {
      if (action === "leave") onLeft();
      else log.record(result.value);
      return null;
    }
    // pen.dev: Room / Members / Leave refused says what to do, not the server's general rule.
    if (result.failure === "refused" && action === "leave" && result.code === "last_admin") {
      return `You're the only admin of ${room.name}. Make someone else an admin before you leave.`;
    }
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return failureOf(result.failure);
  }

  /** Which change of role failed, before why (pen.dev: Room / Members / Role change failed). */
  function roleChangeFailed(action: "make-admin" | "remove-admin-role", member: Member) {
    if (action === "make-admin") return `Couldn't make ${member.name} an admin.`;
    return member.userId === user.id
      ? "Couldn't remove your admin role."
      : `Couldn't remove ${member.name}'s admin role.`;
  }

  /** An action chosen in the panel: removing and leaving wait for a confirmation, the others run at once. */
  async function act(action: MemberAction, member: Member) {
    setMemberError(null);
    if (action === "remove" || action === "leave") {
      setConfirmError(null);
      setConfirming({ action, member });
      return;
    }
    setBusy(member.userId);
    const failure = await runAction(action, member);
    setMemberError(failure === null ? null : `${roleChangeFailed(action, member)} ${failure}`);
    setBusy(null);
  }

  async function confirm() {
    if (!confirming) return;
    setBusy(confirming.member.userId);
    const failure = await runAction(confirming.action, confirming.member);
    setBusy(null);
    if (failure === null) setConfirming(null);
    else setConfirmError(failure);
  }

  return {
    members,
    agents,
    isAdmin,
    busy,
    busyAgent,
    loadAgentCandidates,
    addAgent,
    removeAgent,
    removingAgent,
    removeAgentError,
    confirmRemoveAgent,
    cancelRemoveAgent: () => setRemovingAgent(null),
    memberError,
    confirming,
    confirmError,
    loadCandidates,
    addPerson,
    act,
    confirm,
    cancelConfirm: () => setConfirming(null),
  };
}
