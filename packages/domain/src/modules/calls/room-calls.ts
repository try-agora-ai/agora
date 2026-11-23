import type { CallPlatform } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { MeetingNotes } from "../../ports/meeting-notes-writer.ts";
import { findAgentSummaries } from "../agents/index.ts";
import {
  countCallEvents,
  listAgentRepliesTo,
  listCallUtterances,
  type RoomNotFound,
  requireRoomAccess,
} from "../rooms/index.ts";
import {
  type CallAgentRecord,
  type CallRecord,
  findCall,
  findCallNotes,
  findInviteStartsOfCalls,
  listAgentsOfCalls,
  listCallsOfRoom,
} from "./calls.repo.ts";

/** How many of a Room's calls the Meetings list reads, the newest first. */
const CALLS_LISTED = 100;

/**
 * #1043: the name a call is shown by. The calendar invite's title is not kept (only the Room made for it is named after
 * it), so a call is named by where it happens (#1293): a call inside the Room, or the platform of its external meeting.
 */
const CALL_TITLE: Record<CallPlatform, string> = {
  livekit: "Room call",
  google_meet: "Google Meet call",
  zoom: "Zoom call",
  teams: "Microsoft Teams call",
};

/**
 * #1043: a call as the Room's Meetings list shows it. `scheduled` is an active call a calendar invite set for later,
 * that no bot is in yet; `scheduledFor` is the event's start, for the calls an invite made.
 */
export type CallListing = {
  callId: string;
  state: "scheduled" | "active" | "ended";
  platform: CallPlatform;
  title: string;
  startedAt: Date;
  endedAt: Date | null;
  scheduledFor: Date | null;
  agents: Array<{ agentId: string; name: string }>;
  lines: number;
  hasSummary: boolean;
};

/** #1043: one call's page: its listing, every line spoken in it in order, and the summary its first agent posted. */
export type CallPage = CallListing & {
  transcript: Array<{ seq: number; speaker: { name: string; userId?: string }; text: string; createdAt: Date }>;
  summary: { seq: number; agentId: string; text: string } | null;
  /** The notes written from the transcript when the call ended; null before, or when they could not be written. */
  notes: MeetingNotes | null;
};

async function listingsOf(
  db: Db,
  scope: AuthContext,
  roomId: string,
  calls: CallRecord[],
  now: Date,
): Promise<{ listings: CallListing[]; endedSeqs: Map<string, number> }> {
  const callIds = calls.map((one) => one.id);
  const [agents, counts, invites] = await Promise.all([
    listAgentsOfCalls(db, scope, callIds),
    countCallEvents(db, scope, roomId, callIds),
    findInviteStartsOfCalls(db, scope, callIds),
  ]);
  const names = await findAgentSummaries(db, scope, [...new Set(agents.map((one) => one.agentId))]);
  const endedSeqs = new Map(
    [...counts].flatMap(([callId, count]) => (count.endedSeq === null ? [] : [[callId, count.endedSeq] as const])),
  );
  const summarized = new Set(
    (await listAgentRepliesTo(db, scope, roomId, [...endedSeqs.values()])).map((reply) => reply.replyToSeq),
  );
  const listings = calls.map((found): CallListing => {
    const own = agents.filter((one) => one.callId === found.id);
    const scheduledFor = invites.get(found.id) ?? null;
    const endedSeq = endedSeqs.get(found.id);
    return {
      callId: found.id,
      state: stateOf(found, own, scheduledFor, now),
      platform: found.platform,
      title: CALL_TITLE[found.platform],
      startedAt: found.createdAt,
      endedAt: found.endedAt,
      scheduledFor,
      agents: own.map((one) => ({ agentId: one.agentId, name: names.get(one.agentId)?.name ?? "Agent" })),
      lines: counts.get(found.id)?.lines ?? 0,
      hasSummary: endedSeq !== undefined && summarized.has(endedSeq),
    };
  });
  return { listings, endedSeqs };
}

/** An invite's call is active from the moment it is scheduled; it reads as scheduled until a bot is let in. */
function stateOf(found: CallRecord, agents: CallAgentRecord[], scheduledFor: Date | null, now: Date) {
  if (found.state === "ended") return "ended";
  const someoneIn = agents.some((one) => one.state === "in_call" || one.state === "waiting_room");
  return scheduledFor !== null && scheduledFor > now && !someoneIn ? "scheduled" : "active";
}

/** #1043: the Room's calls, the newest first, for whoever reads the Room. */
export async function listRoomCalls(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<CallListing[], RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  const calls = await listCallsOfRoom(deps.db, auth, roomId, CALLS_LISTED);
  return ok((await listingsOf(deps.db, auth, roomId, calls, deps.clock.now())).listings);
}

/**
 * #1043: one call of the Room, with its transcript (its `call.utterance` events) and its summary: the first agent's
 * reply to the call's `call.ended` (`requestCallSummary`), or null while there is none.
 */
export async function getRoomCall(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; callId: string },
): Promise<Result<CallPage, RoomNotFound | { code: "not_found" }>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const found = await findCall(deps.db, auth, input.callId);
  if (!found || found.roomId !== input.roomId) return err({ code: "not_found" });
  const { listings, endedSeqs } = await listingsOf(deps.db, auth, input.roomId, [found], deps.clock.now());
  const listing = listings[0];
  if (listing === undefined) throw new Error("A call found was not listed");
  const endedSeq = endedSeqs.get(found.id);
  const [lines, replies, notes] = await Promise.all([
    listCallUtterances(deps.db, auth, input.roomId, found.id),
    listAgentRepliesTo(deps.db, auth, input.roomId, endedSeq === undefined ? [] : [endedSeq]),
    findCallNotes(deps.db, auth, found.id),
  ]);
  const summary = replies[0];
  return ok({
    ...listing,
    transcript: lines.map((line) => ({
      seq: line.seq,
      speaker: line.payload.speaker,
      text: line.payload.text,
      createdAt: line.createdAt,
    })),
    summary: summary ? { seq: summary.seq, agentId: summary.agentId, text: summary.text } : null,
    notes,
  });
}
