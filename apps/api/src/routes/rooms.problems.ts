import { toPublicId } from "@agora/contracts";
import type {
  addRoomAgent,
  addRoomMember,
  archiveRoomStoppingRuns,
  changeMemberRole,
  decideApproval,
  dismissRun,
  joinRoom,
  linkCollection,
  listLinkableCollections,
  removeRoomAgent,
  removeRoomMember,
  renameRoom,
  requestAccess,
  restoreRoom,
  retryRun,
  stopRun,
  unlinkCollection,
} from "@agora/domain";
import type { ProblemInput } from "../http/problem.ts";

export const NOT_FOUND = { status: 404, code: "not_found", title: "Not found" } as const;
// #162: says neither who wrote the stored event nor what it is.
/** #439: every write of an archived Room, read-only until an admin restores it. */
export const ROOM_ARCHIVED = {
  status: 409,
  code: "room_archived",
  title: "Room archived",
  detail: "This Room is archived. An admin of the Room can restore it.",
} as const;

export const EVENT_ID_CONFLICT = {
  status: 409,
  code: "event_id_conflict",
  title: "Event id already used",
  detail: "This eventId was already used in the Room. Send the change with a new eventId.",
} as const;

export const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

type MemberChangeError = Exclude<
  Awaited<
    | ReturnType<typeof addRoomMember>
    | ReturnType<typeof changeMemberRole>
    | ReturnType<typeof removeRoomMember>
    | ReturnType<typeof joinRoom>
  >,
  { ok: true }
>["error"];

export function memberChangeProblem(error: MemberChangeError): ProblemInput<404 | 403 | 409> {
  switch (error.code) {
    case "room_not_found":
      return NOT_FOUND;
    case "person_not_found":
      return { status: 404, code: "not_found", title: "Not found", detail: "This person is not in your workspace." };
    case "member_not_found":
      return { status: 404, code: "not_found", title: "Not found", detail: "This person is not in the Room." };
    case "not_room_admin":
      return { status: 403, code: "forbidden", title: "Forbidden", detail: "Only admins of the Room can do this." };
    case "not_owner":
      return {
        status: 403,
        code: "forbidden",
        title: "Forbidden",
        detail: "Only workspace Owners can join a Room on their own. Ask an admin of the Room to add you.",
      };
    case "already_a_member":
      return {
        status: 409,
        code: "already_a_member",
        title: "Already a member",
        detail: "This person is already in the Room.",
      };
    case "role_unchanged":
      return {
        status: 409,
        code: "role_unchanged",
        title: "Role unchanged",
        detail: "The person already has this role.",
      };
    case "last_admin":
      return {
        status: 409,
        code: "last_admin",
        title: "Last admin",
        detail: "A Room always keeps an admin. Make another member an admin first.",
      };
    // #303: the web names the Collections the person lacks from `collections`.
    case "missing_access":
      return missingAccessProblem(error.collections);
    case "event_id_conflict":
      return EVENT_ID_CONFLICT;
    case "room_archived":
      return ROOM_ARCHIVED;
    default:
      return assertNever(error);
  }
}

/** The Collections of a refusal or a list, with their public ids. */
export const publicCollections = (collections: Array<{ collectionId: string; name: string }>) =>
  collections.map((collection) => ({
    collectionId: toPublicId("collection", collection.collectionId),
    name: collection.name,
  }));

function missingAccessProblem(collections: Array<{ collectionId: string; name: string }>): ProblemInput<409> {
  return {
    status: 409,
    code: "missing_access",
    title: "Missing access",
    detail: "This person cannot read every Collection the Room uses. Ask an Owner to give them access first.",
    collections: publicCollections(collections),
  };
}

type AccessRequestError = Exclude<Awaited<ReturnType<typeof requestAccess>>, { ok: true }>["error"];

/** #968: past the hourly limit of a person's access requests, for a Room's entry or for an agent's Collections. */
export const ACCESS_REQUESTS_LIMITED = {
  status: 429,
  code: "rate_limited",
  title: "Too many access requests",
  detail: "You asked for access too many times in the last hour. Wait before asking again.",
} as const;

export function accessRequestProblem(error: AccessRequestError): ProblemInput<404 | 403 | 409 | 429> {
  switch (error.code) {
    case "room_not_found":
      return NOT_FOUND;
    case "person_not_found":
      return { status: 404, code: "not_found", title: "Not found", detail: "This person is not in your workspace." };
    case "agent_not_found":
      return { ...NOT_FOUND, detail: "This agent is not in your workspace." };
    case "not_room_admin":
      return {
        status: 403,
        code: "forbidden",
        title: "Forbidden",
        detail: "Only admins of the Room can ask for access.",
      };
    case "nothing_to_request":
      return {
        status: 409,
        code: "nothing_to_request",
        title: "Nothing to request",
        detail: "This person can already read every Collection the Room uses.",
      };
    case "event_id_conflict":
      return EVENT_ID_CONFLICT;
    case "room_archived":
      return ROOM_ARCHIVED;
    case "rate_limited":
      return ACCESS_REQUESTS_LIMITED;
    default:
      return assertNever(error);
  }
}

type RoomAgentError = Exclude<
  Awaited<ReturnType<typeof addRoomAgent> | ReturnType<typeof removeRoomAgent>>,
  { ok: true }
>["error"];

export function roomAgentProblem(error: RoomAgentError): ProblemInput<404 | 403 | 409> {
  switch (error.code) {
    case "room_not_found":
      return NOT_FOUND;
    case "agent_not_found":
      return { status: 404, code: "not_found", title: "Not found", detail: "This agent is not in your workspace." };
    case "agent_not_in_room":
      return { status: 404, code: "not_found", title: "Not found", detail: "This agent is not in the Room." };
    case "not_room_admin":
      return { status: 403, code: "forbidden", title: "Forbidden", detail: "Only admins of the Room can do this." };
    case "agent_archived":
      return {
        status: 409,
        code: "agent_archived",
        title: "Agent archived",
        detail: "This agent is archived. Restore it in Library before adding it.",
      };
    case "agent_already_in_room":
      return {
        status: 409,
        code: "already_a_member",
        title: "Already in the Room",
        detail: "This agent is already in the Room.",
      };
    case "event_id_conflict":
      return EVENT_ID_CONFLICT;
    case "room_archived":
      return ROOM_ARCHIVED;
    // #754 (ADR-0082): who lacks what the agent brings; the web names them from `userIds` and `collections`.
    case "members_without_access":
      return {
        status: 409,
        code: "members_without_access",
        title: "Members without access",
        detail: "Members of the Room cannot read what this agent knows.",
        userIds: error.userIds.map((userId) => toPublicId("user", userId)),
        // ADR-0082: by name only those the person adding the agent reads; the others counted.
        ...(error.collections.length > 0 && {
          collections: error.collections.map((collection) => ({
            collectionId: toPublicId("collection", collection.collectionId),
            name: collection.name,
          })),
        }),
        extensions: error.hiddenCollectionCount > 0 ? { hiddenCollectionCount: error.hiddenCollectionCount } : {},
      };
    default:
      return assertNever(error);
  }
}

type RoomCollectionError = Exclude<
  Awaited<
    ReturnType<typeof linkCollection> | ReturnType<typeof unlinkCollection> | ReturnType<typeof listLinkableCollections>
  >,
  { ok: true }
>["error"];

export function roomCollectionProblem(error: RoomCollectionError): ProblemInput<404 | 403 | 409> {
  switch (error.code) {
    case "room_not_found":
      return NOT_FOUND;
    // #248: a Collection the admin does not see reads as one that does not exist (ADR-0045).
    case "collection_not_found":
      return { status: 404, code: "not_found", title: "Not found", detail: "This Collection is not available to you." };
    case "collection_not_in_room":
      return { status: 404, code: "not_found", title: "Not found", detail: "This Collection is not in the Room." };
    case "not_room_admin":
      return { status: 403, code: "forbidden", title: "Forbidden", detail: "Only admins of the Room can do this." };
    case "collection_already_in_room":
      return {
        status: 409,
        code: "already_a_member",
        title: "Already in the Room",
        detail: "The Room already uses this Collection.",
      };
    // #301: the admin sees who needs access first; the web names them from `userIds`.
    // #754: the Collection stays while an agent of the Room keeps it.
    case "collection_kept_by_agent":
      return {
        status: 409,
        code: "collection_in_use",
        title: "An agent keeps this Collection",
        detail: "An agent of the Room brought this Collection. Take the agent out of the Room first.",
      };
    case "members_without_access":
      return {
        status: 409,
        code: "members_without_access",
        title: "Members without access",
        detail: `${error.userIds.length === 1 ? "A member" : `${error.userIds.length} members`} of the Room cannot read this Collection.`,
        userIds: error.userIds.map((userId) => toPublicId("user", userId)),
      };
    case "event_id_conflict":
      return EVENT_ID_CONFLICT;
    case "room_archived":
      return ROOM_ARCHIVED;
    default:
      return assertNever(error);
  }
}

type RenameRoomError = Exclude<Awaited<ReturnType<typeof renameRoom>>, { ok: true }>["error"];

export function renameRoomProblem(error: RenameRoomError): ProblemInput<400 | 403 | 404 | 409> {
  switch (error.code) {
    case "room_not_found":
      return NOT_FOUND;
    case "not_room_admin":
      return { status: 403, code: "forbidden", title: "Forbidden", detail: "Only admins of the Room can rename it." };
    case "room_name_required":
      return {
        status: 400,
        code: "validation_failed",
        title: "Invalid request",
        detail: "name: Enter a name for the Room.",
      };
    case "room_name_too_long":
      return {
        status: 400,
        code: "validation_failed",
        title: "Invalid request",
        detail: "name: Use at most 80 characters for the Room name.",
      };
    case "room_name_unchanged":
      return {
        status: 409,
        code: "room_name_unchanged",
        title: "Name unchanged",
        detail: "The Room already has this name.",
      };
    case "event_id_conflict":
      return EVENT_ID_CONFLICT;
    case "room_archived":
      return ROOM_ARCHIVED;
    default:
      return assertNever(error);
  }
}

type ArchiveRoomError = Exclude<Awaited<ReturnType<typeof archiveRoomStoppingRuns>>, { ok: true }>["error"];
type RestoreRoomError = Exclude<Awaited<ReturnType<typeof restoreRoom>>, { ok: true }>["error"];

/** #439: archiving a Room, by an active admin of it or an Owner. */
export function archiveRoomProblem(error: ArchiveRoomError): ProblemInput<403 | 404 | 409> {
  switch (error.code) {
    case "room_not_found":
      return NOT_FOUND;
    case "not_room_admin":
      return {
        status: 403,
        code: "forbidden",
        title: "Forbidden",
        detail: "Only admins of the Room and Owners can archive it.",
      };
    case "default_room_not_archivable":
      return {
        status: 409,
        code: "default_room_not_archivable",
        title: "The default Room stays",
        detail: "The workspace's default Room can't be archived.",
      };
    case "room_archived":
      return { ...ROOM_ARCHIVED, detail: "This Room is archived already." };
    case "event_id_conflict":
      return EVENT_ID_CONFLICT;
    default:
      return assertNever(error);
  }
}

/** #439: restoring an archived Room, by an active admin of it. */
export function restoreRoomProblem(error: RestoreRoomError): ProblemInput<403 | 404 | 409> {
  switch (error.code) {
    case "room_not_found":
      return NOT_FOUND;
    case "not_room_admin":
      return { status: 403, code: "forbidden", title: "Forbidden", detail: "Only admins of the Room can restore it." };
    case "room_not_archived":
      return {
        status: 409,
        code: "room_not_archived",
        title: "Room not archived",
        detail: "This Room is not archived.",
      };
    case "event_id_conflict":
      return EVENT_ID_CONFLICT;
    default:
      return assertNever(error);
  }
}

type DismissRunError = Exclude<Awaited<ReturnType<typeof dismissRun>>, { ok: true }>["error"];
type RetryRunError = Exclude<Awaited<ReturnType<typeof retryRun>>, { ok: true }>["error"];

/** #20: the dismissal of the line of a run that stopped or failed. */
export function dismissRunProblem(error: DismissRunError): ProblemInput<404 | 403 | 409> {
  switch (error.code) {
    case "room_not_found":
    case "run_not_found":
      return NOT_FOUND;
    case "cannot_dismiss_run":
      return {
        status: 403,
        code: "forbidden",
        title: "Forbidden",
        detail: "Only who asked for the run and the Room's admins can dismiss it.",
      };
    case "run_not_dismissable":
      return {
        status: 409,
        code: "run_not_dismissable",
        title: "Nothing to dismiss",
        detail: "This run did not stop at a limit nor fail.",
      };
    case "event_id_conflict":
      return EVENT_ID_CONFLICT;
    default:
      return assertNever(error);
  }
}

/** #233: "Try again" on the line of a run that failed or stopped at a limit. */
export function retryRunProblem(error: RetryRunError): ProblemInput<404 | 403 | 409 | 503> {
  switch (error.code) {
    case "room_not_found":
    case "run_not_found":
      return NOT_FOUND;
    case "agent_assist_unavailable":
      return {
        status: 503,
        code: "agent_assist_unavailable",
        title: "Metis unavailable",
        detail: "No model is available for Metis in this workspace. Try again when a model is available.",
      };
    case "cannot_retry_run":
      return {
        status: 403,
        code: "forbidden",
        title: "Forbidden",
        detail: "Only who asked for the run and the Room's admins can try it again.",
      };
    case "run_not_retryable":
      return {
        status: 409,
        code: "run_not_retryable",
        title: "Nothing to try again",
        detail: "This run did not fail nor stop at a limit, or its line is gone.",
      };
    case "room_archived":
      return ROOM_ARCHIVED;
    default:
      return assertNever(error);
  }
}

type DecideApprovalError = Exclude<Awaited<ReturnType<typeof decideApproval>>, { ok: true }>["error"];

/** #386: a decision on an agent's request for a write of a Tool. */
export function decideApprovalProblem(error: DecideApprovalError): ProblemInput<404 | 403 | 409> {
  switch (error.code) {
    case "room_not_found":
    case "approval_not_found":
      return NOT_FOUND;
    case "cannot_decide_approval":
      return {
        status: 403,
        code: "forbidden",
        title: "Forbidden",
        detail:
          "Only active members of the Room can approve or decline an action, and an action made with a person's own account only that person can decide.",
      };
    case "cannot_make_approval_rule":
      return {
        status: 403,
        code: "forbidden",
        title: "Forbidden",
        detail:
          "Only someone who can approve this action can always allow it, and never for an action made with someone else's own account.",
      };
    case "approval_not_pending":
      return {
        status: 409,
        code: "approval_not_pending",
        title: "Already decided",
        detail: "Someone decided this action already.",
      };
    case "approval_expired":
      return {
        status: 409,
        code: "approval_expired",
        title: "Expired",
        detail: "Nobody decided this action in time, so it was declined.",
      };
    case "event_id_conflict":
      return EVENT_ID_CONFLICT;
    case "room_archived":
      return ROOM_ARCHIVED;
    default:
      return assertNever(error);
  }
}

type StopRunError = Exclude<Awaited<ReturnType<typeof stopRun>>, { ok: true }>["error"];

/** #387: "Stop" or "Remove from queue" on a run of the Room. */
export function stopRunProblem(error: StopRunError): ProblemInput<404 | 403 | 409> {
  switch (error.code) {
    case "room_not_found":
    case "run_not_found":
      return NOT_FOUND;
    case "cannot_stop_run":
      return {
        status: 403,
        code: "forbidden",
        title: "Forbidden",
        detail: "Only active members of the Room can stop a run or remove it from the queue.",
      };
    case "run_not_stoppable":
      return {
        status: 409,
        code: "run_not_stoppable",
        title: "Already finished",
        detail: "This run already finished, so there is nothing to stop.",
      };
    case "event_id_conflict":
      return EVENT_ID_CONFLICT;
    default:
      return assertNever(error);
  }
}
