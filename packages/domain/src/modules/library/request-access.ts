import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findActiveRole, findPeopleNames, listOwners, sendEmail } from "../identity/index.ts";
import { canRequestAccess, canSeeAgent, missingCollections } from "../policy/index.ts";
import {
  type EntryFacts,
  holdAccessRequest,
  holdOpenAccessRequests,
  insertAccessRequest,
  listActiveMemberIds,
  lockRoom,
  type NamedCollection,
  type RoomNotFound,
  requireRoomAccess,
} from "../rooms/index.ts";
import { type AccessRequestLimited, limitAccessRequests } from "./access-request-limit.ts";
import { entryAccess, holdPersonAccess } from "./entry-requirement.ts";
import { findGrantedCollectionIds } from "./grants.repo.ts";
import { findOpenCollectionIds, holdCollectionStates, listAgentCurrentCollectionIds } from "./library.repo.ts";

type RequestAccessError =
  | RoomNotFound
  | { code: "not_room_admin" }
  | { code: "person_not_found" }
  | { code: "agent_not_found" }
  | { code: "nothing_to_request" }
  | { code: "event_id_conflict" }
  | { code: "room_archived" }
  | AccessRequestLimited;

/**
 * What the email to the Owners says: names of people, of the Room, of the agent asked for (#959) and of the
 * Collections, never a message of the Room.
 */
type Request = {
  adminName: string;
  personName: string;
  roomName: string;
  agentName: string | undefined;
  collections: NamedCollection[];
};

type RequestInput = { roomId: string; eventId: string; userId: string; agentId?: string | undefined };

/**
 * #959 (ADR-0082): what a member of the Room lacks to read what the agent knows, which keeps the agent out of it. Only
 * an admin who sees the agent (`canSeeAgent`, ADR-0106) asks, so every Collection named is one they read; an agent
 * they do not see, or not of the workspace, is not found. The person must be an active member of the Room.
 */
async function holdAgentEntryFacts(
  tx: Tx,
  auth: AuthContext,
  input: { roomId: string; userId: string; agentId: string },
): Promise<Result<EntryFacts & { agentName: string }, { code: "agent_not_found" } | { code: "person_not_found" }>> {
  const agent = (await findAgentSummaries(tx, auth, [input.agentId])).get(input.agentId);
  if (agent?.origin !== "workspace") return err({ code: "agent_not_found" });
  // ADR-0026: the Collections' rows, by id, after the Room's.
  const states = await holdCollectionStates(tx, auth, await listAgentCurrentCollectionIds(tx, auth, input.agentId));
  const required = states.filter((state) => state.status === "active").map((state) => state.id);
  // Review N1 (ADR-0054): the admin's access is only who may ask, read without locks; the person's grants alone are
  // held, in the order of `lockGrants`, as the request of a Room's entry holds them.
  const admin = {
    role: await findActiveRole(tx, auth, auth.userId),
    grantedCollectionIds: await findGrantedCollectionIds(tx, auth, auth.userId),
    openCollectionIds: await findOpenCollectionIds(tx, auth),
  };
  if (!canSeeAgent(admin, required)) return err({ code: "agent_not_found" });
  if (!(await listActiveMemberIds(tx, auth, input.roomId)).includes(input.userId)) {
    return err({ code: "person_not_found" });
  }
  return ok({ agentName: agent.name, required, person: await holdPersonAccess(tx, auth, input.userId) });
}

type Decided = { collections: NamedCollection[]; resent: boolean; request?: Request };

/**
 * The request already written with `eventId`, as a resend; another request with it, in this Room or in another, or
 * (#959) another admin's, or (#968) for another agent or without one, is a conflict (#162, ADR-0053): the Collections
 * it asked for go only to who asked.
 */
async function resendOf(
  tx: Tx,
  auth: AuthContext,
  input: { roomId: string; eventId: string; userId: string; agentId?: string | undefined },
): Promise<Result<Decided, { code: "event_id_conflict" }> | undefined> {
  const stored = await holdAccessRequest(tx, auth, input.eventId);
  // The entries of one eventId are one request's, written at once: the first says where, whose and by whom.
  const [previous] = stored;
  if (!previous) return undefined;
  if (
    previous.roomId !== input.roomId ||
    previous.agentId !== (input.agentId ?? null) ||
    previous.subjectId !== input.userId ||
    previous.actorId !== auth.userId
  ) {
    return err({ code: "event_id_conflict" });
  }
  const collections = await entryAccess.name(
    tx,
    auth,
    stored.map((entry) => entry.collectionId),
  );
  return ok({ collections, resent: true });
}

/**
 * #303 (P6): an active admin of the Room asks the Owners for a person's access to the Collections of the Room's entry
 * requirement they lack. Each Owner gets an email with the person, the Room, and each Collection with the link to its
 * Access (no message of the Room), and the request is written to the log of audit, one `access.requested` per
 * Collection. A resend of the same `eventId`, even at once, emails nobody again: it finds the request under a lock of
 * the `eventId` in the workspace, and a request in another Room with it, even at once, gets `event_id_conflict`. A
 * member who is not the Room's admin gets `not_room_admin`; who does not read the Room, `room_not_found`. There is no
 * queue of requests: an Owner grants the access in Access, as for anyone. #959: with `agentId`, the Collections asked
 * for are those of the agent the member does not read, which keep the agent out of the Room (`holdAgentEntryFacts`).
 * #968: the email names only the Collections no open request asked for the person yet, and none goes when there are
 * none; past `limitAccessRequests`, the admin gets `rate_limited`.
 */
export async function requestAccess(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "mailer" | "webOrigin">,
  auth: AuthContext,
  input: RequestInput,
): Promise<Result<{ collections: NamedCollection[]; resent: boolean }, RequestAccessError>> {
  const limited = await limitAccessRequests(deps, auth);
  if (limited) {
    deps.logger.info("access request refused", { ...logFields(auth, input), reason: limited.code });
    return err(limited);
  }
  const now = deps.clock.now();
  const decided = await deps.db.transaction(async (tx): Promise<Result<Decided, RequestAccessError>> => {
    // The Room's lock first (ADR-0026, order of locks): the entry requirement is read as it stands (ADR-0053). Then
    // the eventId's: two sends of it, in this Room or another, take turns, so the second finds the first.
    if (!(await lockRoom(tx, auth, input.roomId))) return err({ code: "room_not_found" });
    const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
    if (!access.ok) return access;
    if (!canRequestAccess(access.value)) return err({ code: "not_room_admin" });
    // #439: the request is the step of adding a person, which an archived Room does not take.
    if (access.value.archived) return err({ code: "room_archived" });
    const resent = await resendOf(tx, auth, input);
    if (resent) return resent;

    const asked: Result<EntryFacts & { agentName?: string }, RequestAccessError> =
      input.agentId === undefined
        ? ok(await entryAccess.hold(tx, auth, input))
        : await holdAgentEntryFacts(tx, auth, { ...input, agentId: input.agentId });
    if (!asked.ok) return asked;
    const facts = asked.value;
    if (facts.person.role === null) return err({ code: "person_not_found" });
    const missing = missingCollections(facts.person, facts.required);
    if (missing.length === 0) return err({ code: "nothing_to_request" });
    // #968: the Owners hear once of a person's Collection, until its request is answered; this one is written anyway.
    const open = await holdOpenAccessRequests(tx, auth, input.userId, missing);
    await insertAccessRequest(tx, auth, {
      eventId: input.eventId,
      roomId: input.roomId,
      agentId: input.agentId,
      subjectId: input.userId,
      collectionIds: missing,
      ids: missing.map(() => uuidv7(now)),
      createdAt: now,
    });
    const collections = await entryAccess.name(tx, auth, missing);
    const news = collections.filter((collection) => !open.has(collection.collectionId));
    if (news.length === 0) return ok({ collections, resent: false });
    const names = await findPeopleNames(tx, auth, [auth.userId, input.userId]);
    return ok({
      collections,
      resent: false,
      request: {
        adminName: names.get(auth.userId) ?? "",
        personName: names.get(input.userId) ?? "",
        roomName: access.value.room.name,
        agentName: facts.agentName,
        collections: news,
      },
    });
  });
  if (!decided.ok) {
    deps.logger.info("access request refused", { ...logFields(auth, input), reason: decided.error.code });
    return decided;
  }
  const { collections, resent, request } = decided.value;
  if (!request) return ok({ collections, resent });

  // After the commit (no I/O in the transaction): the request stays written when an email fails.
  const owners = await listOwners(deps.db, auth);
  let sent = 0;
  for (const owner of owners) if (await sendEmail(deps, accessRequestEmail(deps, owner.email, request))) sent += 1;
  // The source of agora.room.access_request.count; ids and counts only (ADR-0014).
  deps.logger.info("access requested", {
    ...logFields(auth, input),
    collectionCount: collections.length,
    ownerCount: owners.length,
    emailsSent: sent,
  });
  return ok({ collections, resent: false });
}

const logFields = (auth: AuthContext, input: RequestInput) => ({
  roomId: toPublicId("room", input.roomId),
  agentId: input.agentId && toPublicId("agent", input.agentId),
  actorId: toPublicId("user", auth.userId),
  subjectId: toPublicId("user", input.userId),
  workspaceId: toPublicId("workspace", auth.workspaceId),
});

function accessRequestEmail(deps: Pick<Deps, "webOrigin">, to: string, request: Request) {
  const { adminName, personName, roomName, agentName, collections } = request;
  const links = collections.map(
    (collection) =>
      `- ${collection.name}: ${deps.webOrigin}/library/collections/${toPublicId("collection", collection.collectionId)}`,
  );
  if (agentName !== undefined) {
    return {
      kind: "access_request" as const,
      to,
      subject: `${adminName} asks you to give ${personName} access to what ${agentName} knows`,
      text: [
        `${adminName}, an admin on Ágora, wants to add the agent ${agentName} to the Room ${roomName}.`,
        `${personName} is in the Room and can't read all it knows. ${personName} needs access to:`,
        "",
        ...links,
        "",
        `Open each Collection and give access in Access. Then the admin can add ${agentName}.`,
      ].join("\n"),
    };
  }
  return {
    kind: "access_request" as const,
    to,
    subject: `${adminName} asks you to give ${personName} access to join ${roomName}`,
    text: [
      `${adminName}, an admin of the Room ${roomName} on Ágora, wants to add ${personName} to it.`,
      `${personName} can join once they have access to:`,
      "",
      ...links,
      "",
      "Open each Collection and give access in Access. Then the admin can add them.",
    ].join("\n"),
  };
}
