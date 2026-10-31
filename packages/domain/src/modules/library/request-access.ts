import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findPeopleNames, listOwners, sendEmail } from "../identity/index.ts";
import { canRequestAccess, missingCollections } from "../policy/index.ts";
import {
  holdAccessRequest,
  insertAccessRequest,
  lockRoom,
  type NamedCollection,
  type RoomNotFound,
  requireRoomAccess,
} from "../rooms/index.ts";
import { entryAccess } from "./entry-requirement.ts";

type RequestAccessError =
  | RoomNotFound
  | { code: "not_room_admin" }
  | { code: "person_not_found" }
  | { code: "nothing_to_request" }
  | { code: "event_id_conflict" }
  | { code: "room_archived" };

/** What the email to the Owners says: names of people, of the Room and of the Collections, never a message of it. */
type Request = { adminName: string; personName: string; roomName: string; collections: NamedCollection[] };

type Decided = { collections: NamedCollection[]; resent: boolean; request?: Request };

/**
 * The request already written with `eventId`, as a resend; another request with it, in this Room or in another, is a
 * conflict (#162, ADR-0053).
 */
async function resendOf(
  tx: Tx,
  auth: AuthContext,
  input: { roomId: string; eventId: string; userId: string },
): Promise<Result<Decided, { code: "event_id_conflict" }> | undefined> {
  const stored = await holdAccessRequest(tx, auth, input.eventId);
  if (stored.length === 0) return undefined;
  if (stored.some((entry) => entry.roomId !== input.roomId || entry.subjectId !== input.userId)) {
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
 * queue of requests: an Owner grants the access in Access, as for anyone.
 */
export async function requestAccess(
  deps: Pick<Deps, "db" | "clock" | "logger" | "mailer" | "webOrigin">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; userId: string },
): Promise<Result<{ collections: NamedCollection[]; resent: boolean }, RequestAccessError>> {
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

    const facts = await entryAccess.hold(tx, auth, { roomId: input.roomId, userId: input.userId });
    if (facts.person.role === null) return err({ code: "person_not_found" });
    const missing = missingCollections(facts.person, facts.required);
    if (missing.length === 0) return err({ code: "nothing_to_request" });
    await insertAccessRequest(tx, auth, {
      eventId: input.eventId,
      roomId: input.roomId,
      subjectId: input.userId,
      collectionIds: missing,
      ids: missing.map(() => uuidv7(now)),
      createdAt: now,
    });
    const collections = await entryAccess.name(tx, auth, missing);
    const names = await findPeopleNames(tx, auth, [auth.userId, input.userId]);
    return ok({
      collections,
      resent: false,
      request: {
        adminName: names.get(auth.userId) ?? "",
        personName: names.get(input.userId) ?? "",
        roomName: access.value.room.name,
        collections,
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

const logFields = (auth: AuthContext, input: { roomId: string; userId: string }) => ({
  roomId: toPublicId("room", input.roomId),
  actorId: toPublicId("user", auth.userId),
  subjectId: toPublicId("user", input.userId),
  workspaceId: toPublicId("workspace", auth.workspaceId),
});

function accessRequestEmail(deps: Pick<Deps, "webOrigin">, to: string, request: Request) {
  const { adminName, personName, roomName, collections } = request;
  return {
    kind: "access_request" as const,
    to,
    subject: `${adminName} asks you to give ${personName} access to join ${roomName}`,
    text: [
      `${adminName}, an admin of the Room ${roomName} on Ágora, wants to add ${personName} to it.`,
      `${personName} can join once they have access to:`,
      "",
      ...collections.map(
        (collection) =>
          `- ${collection.name}: ${deps.webOrigin}/library/collections/${toPublicId("collection", collection.collectionId)}`,
      ),
      "",
      "Open each Collection and give access in Access. Then the admin can add them.",
    ].join("\n"),
  };
}
