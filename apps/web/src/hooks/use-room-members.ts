import type {
  AgentResponse,
  MeResponse,
  RoomAgentEntryResponse,
  RoomCandidatesResponse,
  RoomEvent,
  RoomResponse,
} from "@agora/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MemberAction } from "@/components/agora/member-row.tsx";
import { useReadSignal } from "@/hooks/use-read-signal.ts";
import type { RoomPermissions } from "@/hooks/use-room-permissions.ts";
import {
  type ApiClient,
  type ApiFailure,
  addRoomAgent,
  addRoomMember,
  changeMemberRole,
  fetchAgents,
  fetchRoom,
  fetchRoomAgentEntry,
  fetchRoomCandidates,
  fetchRoomCollections,
  removeRoomAgent,
  removeRoomMember,
  requestAgentAccess,
  requestRoomAccess,
} from "@/lib/api.ts";
import { agentsAfter, membersAfter, type OpenedMember } from "@/lib/room-members.ts";

type Member = RoomResponse["members"][number];
/** What "Add people" lists (#309): who can be added, and the Collections the Room requires to join it, by name. */
export type Candidates = { people: RoomCandidatesResponse["people"]; requirement: string[] };
/** Why a person was not added: the message to show, or the Collections they lost access to after being chosen. */
export type AddFailure = string | { missing: RoomCandidatesResponse["people"][number]["missingCollections"] };

/**
 * #756 (ADR-0082): an agent refused because members of the Room cannot read what it knows: who, the Collections the
 * admin reads by name and the others counted; or the message to show.
 */
export type AgentAddFailure =
  | string
  | { userIds: string[]; collections: { collectionId: string; name: string }[]; hiddenCollectionCount: number };
type Agent = RoomResponse["agents"][number];
/**
 * The Room as opened; one read before #17 has no agents, and one before #310 no member status. #439: its archived
 * state and who archives or restores it, which the screens of #441 read, may be absent.
 */
type OpenedRoom = Omit<
  RoomResponse,
  | "agents"
  | "members"
  | keyof RoomPermissions
  | "archived"
  | "canArchive"
  | "canRestore"
  | "turnTaking"
  | "canChangeTurnTaking"
  | "welcomeNewMembers"
  | "canChangeWelcome"
> &
  Partial<
    Pick<
      RoomResponse,
      | "archived"
      | "canArchive"
      | "canRestore"
      | "turnTaking"
      | "canChangeTurnTaking"
      | "welcomeNewMembers"
      | "canChangeWelcome"
    >
  > & {
    agents?: Agent[];
    members: OpenedMember[];
  };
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
  const readSignal = useReadSignal(client, room.id);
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

  const projected = useMemo(() => membersAfter(room.members, log.events), [room.members, log.events]);
  // ADR-0137: who joined after the Room opened comes from the log without a photo version, so the Room is read again
  // once for them; until it answers, or if it fails, they show their initials.
  const [joinedPhotos, setJoinedPhotos] = useState<ReadonlyMap<string, string | null>>(new Map());
  const joined = useMemo(() => {
    const opened = new Set(room.members.map((member) => member.userId));
    return projected
      .filter((member) => !opened.has(member.userId) && !joinedPhotos.has(member.userId))
      .map((member) => member.userId)
      .join(",");
  }, [projected, room.members, joinedPhotos]);
  useEffect(() => {
    if (joined === "") return;
    const controller = new AbortController();
    void fetchRoom(client, room.id, controller.signal).then((result) => {
      if (!result.ok) return;
      setJoinedPhotos((known) => {
        const next = new Map(known);
        for (const userId of joined.split(",")) {
          next.set(userId, result.value.members.find((member) => member.userId === userId)?.photoVersion ?? null);
        }
        return next;
      });
    });
    return () => controller.abort();
  }, [client, room.id, joined]);
  const members = useMemo(
    () =>
      projected.map((member) => {
        const photoVersion = joinedPhotos.get(member.userId);
        return photoVersion === undefined || member.photoVersion !== null ? member : { ...member, photoVersion };
      }),
    [projected, joinedPhotos],
  );
  const openedAgents = room.agents;
  const agents = useMemo(() => agentsAfter(openedAgents ?? [], log.events), [openedAgents, log.events]);

  const failureOf = (failure: Exclude<ApiFailure, "unauthenticated"> | "not_found") =>
    failure === "not_found" ? "Room not found." : failureText(failure);

  const loadCandidates = useCallback(
    async (signal?: AbortSignal): Promise<Candidates | string> => {
      const combined = signal ? AbortSignal.any([readSignal(), signal]) : readSignal();
      // The requirement is only context for the list: without it, the dialog lists the people and states no rule.
      const [result, collections] = await Promise.all([
        fetchRoomCandidates(client, room.id, combined),
        fetchRoomCollections(client, room.id, combined),
      ]);
      if (result.ok) {
        const requirement = collections.ok ? collections.value.collections.map((collection) => collection.name) : [];
        return { people: result.value.people, requirement };
      }
      if (result.failure === "refused") return result.message;
      if (result.failure === "unauthenticated") {
        signedOutRef.current();
        return "Your session ended.";
      }
      return failureText(result.failure);
    },
    [client, room.id, failureText],
  );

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
    if (
      result.ok ||
      (result.failure !== "unreachable" && result.failure !== "unexpected" && result.failure !== "unavailable")
    ) {
      uncertain.current.delete(key);
    }
    return result;
  }

  /** Adds one person; resolves with why they were not added, or `null`. */
  async function addPerson(userId: string): Promise<AddFailure | null> {
    const result = await attempt(`add:${userId}`, (eventId) => addRoomMember(client, room.id, { eventId, userId }));
    if (result.ok) {
      log.record(result.value);
      return null;
    }
    // #303: the person lost access to a Collection of the Room after being chosen; the dialog names it.
    if (result.failure === "refused" && result.code === "missing_access" && result.collections) {
      return { missing: result.collections };
    }
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return failureOf(result.failure);
  }

  /**
   * "Request access" (#303, #309): emails the Owners for the person's access to the Collections the Room requires;
   * resolves with those Collections, or the message to show. A request left without an answer is sent again with its
   * `eventId`, so the Owners get one email.
   */
  async function requestAccess(userId: string): Promise<{ requested: string[] } | string> {
    const result = await attempt(`request:${userId}`, (eventId) =>
      requestRoomAccess(client, room.id, { eventId, userId }),
    );
    if (result.ok) return { requested: result.value.collections.map((collection) => collection.name) };
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return "Your session ended.";
    }
    return failureText(result.failure);
  }

  /**
   * #959: emails the Owners for the access of a member who keeps the agent out of the Room; `null`, or the message to
   * show. Its own `eventId` per agent and member: one held for the Room's entry is never sent for an agent.
   */
  async function requestAgentEntryAccess(agentId: string, userId: string): Promise<string | null> {
    const result = await attempt(`request:${agentId}:${userId}`, (eventId) =>
      requestRoomAccess(client, room.id, { eventId, userId, agentId }),
    );
    if (result.ok) return null;
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return "Your session ended.";
    }
    return failureText(result.failure);
  }

  async function requestKnowledgeAccess(agentId: string): Promise<string | null> {
    const result = await attempt(`request-agent:${agentId}`, (eventId) =>
      requestAgentAccess(client, agentId, { eventId }),
    );
    if (result.ok) return null;
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return "Your session ended.";
    }
    return failureText(result.failure);
  }

  /**
   * "Add agent" (#17): the catalog's active agents, or the message to show. The step reads it once and leaves out the
   * Room's agents as the log has them, so one removed while it is open can be added again (#421).
   */
  const loadAgentCandidates = useCallback(
    async (signal?: AbortSignal): Promise<AgentResponse[] | string> => {
      const result = await fetchAgents(client, signal ? AbortSignal.any([readSignal(), signal]) : readSignal());
      if (result.ok) return result.value.agents.filter((agent) => !agent.archived);
      if (result.failure === "unauthenticated") {
        signedOutRef.current();
        return "Your session ended.";
      }
      return failureText(result.failure);
    },
    [client, failureText],
  );

  /**
   * #945: before the agent is chosen, who in the Room does not read what it knows (ADR-0082: they would keep it out),
   * or the message to show.
   */
  async function previewAgentEntry(agentId: string): Promise<RoomAgentEntryResponse["missingAccess"] | string> {
    const result = await fetchRoomAgentEntry(client, room.id, agentId);
    if (result.ok) return result.value.missingAccess;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return "Your session ended.";
    }
    return failureText(result.failure);
  }

  /** Adds one agent; resolves with what to show when it was not added, or `null`. */
  async function addAgent(agentId: string): Promise<AgentAddFailure | null> {
    const result = await attempt(`add-agent:${agentId}`, (eventId) =>
      addRoomAgent(client, room.id, { eventId, agentId }),
    );
    if (result.ok) {
      log.record(result.value);
      return null;
    }
    if (result.failure === "refused") {
      const { code, userIds = [], collections = [], hiddenCollectionCount = 0 } = result;
      // #756: who cannot read what the agent knows, for the step to name; any other refusal is its message.
      return code === "members_without_access" ? { userIds, collections, hiddenCollectionCount } : result.message;
    }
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
  async function act(action: Exclude<MemberAction, "message">, member: Member) {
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
    busy,
    busyAgent,
    loadAgentCandidates,
    previewAgentEntry,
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
    requestAccess,
    requestKnowledgeAccess,
    requestAgentEntryAccess,
    act,
    confirm,
    cancelConfirm: () => setConfirming(null),
  };
}
