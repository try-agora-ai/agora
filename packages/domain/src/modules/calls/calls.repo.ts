import { CallPlatform } from "@agora/contracts";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { MeetingNotes } from "../../ports/meeting-notes-writer.ts";
import type { AgentGateState } from "../participation/index.ts";
import { call, callAgent, callInvite } from "./calls.schema.ts";

export type CallRecord = {
  id: string;
  workspaceId: string;
  roomId: string;
  startedBy: string;
  /** ADR-0138: `livekit` is a call inside the Room, with no meeting link; an external meeting (ADR-0143) has one. */
  platform: CallPlatform;
  meetingUrl: string | null;
  state: "active" | "ended";
  createdAt: Date;
  endedAt: Date | null;
};

/**
 * How an agent is in the call: `joining` until the voice bridge (ADR-0140) or a meeting bot brings it in, then
 * `in_call`, and `left` or `failed` at the end. `waiting_room` was a meeting bot's, at a host's door (ADR-0118).
 */
export type CallAgentState = "joining" | "waiting_room" | "in_call" | "left" | "failed";

export type CallAgentRecord = {
  id: string;
  callId: string;
  agentId: string;
  botRef: string | null;
  state: CallAgentState;
  gate: AgentGateState;
  createdAt: Date;
  /** #1370: when the agent last came into the call; null before it did. */
  enteredAt: Date | null;
};

const callColumns = {
  id: call.id,
  workspaceId: call.workspaceId,
  roomId: call.roomId,
  startedBy: call.startedBy,
  platform: call.platform,
  meetingUrl: call.meetingUrl,
  state: call.state,
  createdAt: call.createdAt,
  endedAt: call.endedAt,
};

const agentColumns = {
  id: callAgent.id,
  callId: callAgent.callId,
  agentId: callAgent.agentId,
  botRef: callAgent.botRef,
  state: callAgent.state,
  gate: callAgent.gate,
  createdAt: callAgent.createdAt,
  enteredAt: callAgent.enteredAt,
};

const AGENT_STATES: readonly CallAgentState[] = ["joining", "waiting_room", "in_call", "left", "failed"];

// The checks of the tables hold the states to these lists; a value out of them is a bug.
function asPlatform(platform: string): CallPlatform {
  const found = CallPlatform.options.find((one) => one === platform);
  if (found !== undefined) return found;
  throw new Error(`A call has an unknown platform: ${platform}`);
}
function asCallState(state: string): CallRecord["state"] {
  if (state === "active" || state === "ended") return state;
  throw new Error(`A call has an unknown state: ${state}`);
}
function asAgentState(state: string): CallAgentState {
  const found = AGENT_STATES.find((one) => one === state);
  if (found === undefined) throw new Error(`An agent of a call has an unknown state: ${state}`);
  return found;
}
/** The gate state is written only by `setCallAgentGate` and `insertCall`, from an `AgentGateState`. */
function asGate(value: unknown): AgentGateState {
  const gate = isGate(value) ? value : null;
  if (gate === null) throw new Error("An agent of a call has a gate state of another shape");
  return gate;
}
function isGate(value: unknown): value is AgentGateState {
  return (
    value !== null &&
    typeof value === "object" &&
    "entries" in value &&
    Array.isArray(value.entries) &&
    "handRaised" in value &&
    typeof value.handRaised === "boolean"
  );
}

type CallRow = { [K in keyof typeof callColumns]: (typeof call.$inferSelect)[K] };
type AgentRow = { [K in keyof typeof agentColumns]: (typeof callAgent.$inferSelect)[K] };
const toCall = (row: CallRow): CallRecord => ({
  ...row,
  platform: asPlatform(row.platform),
  state: asCallState(row.state),
});
const toAgent = (row: AgentRow): CallAgentRecord => ({
  ...row,
  state: asAgentState(row.state),
  gate: asGate(row.gate),
});

export async function insertCall(
  tx: Tx,
  scope: WorkspaceScope,
  row: Omit<CallRecord, "workspaceId" | "state" | "endedAt">,
  agents: Array<{ id: string; agentId: string; gate: AgentGateState }>,
) {
  await tx.insert(call).values({ ...row, workspaceId: scope.workspaceId, state: "active" });
  await tx.insert(callAgent).values(
    agents.map((one) => ({
      ...one,
      workspaceId: scope.workspaceId,
      callId: row.id,
      state: "joining",
      createdAt: row.createdAt,
    })),
  );
}

export async function findActiveCallOfRoom(db: Db | Tx, scope: WorkspaceScope, roomId: string) {
  const [row] = await db
    .select(callColumns)
    .from(call)
    .where(and(inWorkspace(call.workspaceId, scope), eq(call.roomId, roomId), eq(call.state, "active")))
    .limit(1);
  return row && toCall(row);
}

export async function findCall(db: Db | Tx, scope: WorkspaceScope, callId: string) {
  const [row] = await db
    .select(callColumns)
    .from(call)
    .where(and(inWorkspace(call.workspaceId, scope), eq(call.id, callId)))
    .limit(1);
  return row && toCall(row);
}

/** #1043: the Room's calls, the newest first, at most `limit`. */
export async function listCallsOfRoom(db: Db | Tx, scope: WorkspaceScope, roomId: string, limit: number) {
  const rows = await db
    .select(callColumns)
    .from(call)
    .where(and(inWorkspace(call.workspaceId, scope), eq(call.roomId, roomId)))
    .orderBy(desc(call.createdAt), desc(call.id))
    .limit(limit);
  return rows.map(toCall);
}

/** #1043: the agents of each call among `callIds`, each call's in the order they were brought. */
export async function listAgentsOfCalls(db: Db | Tx, scope: WorkspaceScope, callIds: string[]) {
  if (callIds.length === 0) return [];
  const rows = await db
    .select(agentColumns)
    .from(callAgent)
    .where(and(inWorkspace(callAgent.workspaceId, scope), inArray(callAgent.callId, callIds)))
    .orderBy(asc(callAgent.createdAt), asc(callAgent.id));
  return rows.map(toAgent);
}

/** #1043 (F8): when the calendar event of each call among `callIds` starts, for the calls an invite scheduled. */
export async function findInviteStartsOfCalls(
  db: Db | Tx,
  scope: WorkspaceScope,
  callIds: string[],
): Promise<Map<string, Date>> {
  if (callIds.length === 0) return new Map();
  const rows = await db
    .select({ callId: callInvite.callId, startsAt: callInvite.startsAt })
    .from(callInvite)
    .where(
      and(
        inWorkspace(callInvite.workspaceId, scope),
        isNotNull(callInvite.callId),
        inArray(callInvite.callId, callIds),
      ),
    );
  return new Map(rows.flatMap((row) => (row.callId === null ? [] : [[row.callId, row.startsAt] as const])));
}

/** The agents of the call, in the order they were brought. */
export async function listCallAgents(db: Db | Tx, scope: WorkspaceScope, callId: string) {
  const rows = await db
    .select(agentColumns)
    .from(callAgent)
    .where(and(inWorkspace(callAgent.workspaceId, scope), eq(callAgent.callId, callId)))
    .orderBy(asc(callAgent.createdAt), asc(callAgent.id));
  return rows.map(toAgent);
}

/** Ends the call once: the second ending, or of a call already ended, changes nothing and returns false. */
export async function markCallEnded(tx: Tx, scope: WorkspaceScope, callId: string, at: Date): Promise<boolean> {
  const rows = await tx
    .update(call)
    .set({ state: "ended", endedAt: at })
    .where(and(inWorkspace(call.workspaceId, scope), eq(call.id, callId), eq(call.state, "active")))
    .returning({ id: call.id });
  return rows.length > 0;
}

/**
 * #1216 (ADR-0140): an agent of a call inside a Room is in it or out of it, as the media server last saw it: unlike a
 * meeting bot's, the state goes back to `in_call` when the voice bridge brings the agent in again after a fall.
 */
export async function setCallAgentPresence(
  db: Db | Tx,
  scope: WorkspaceScope,
  callAgentId: string,
  state: "in_call" | "left",
  at: Date,
) {
  await db
    .update(callAgent)
    .set(state === "in_call" ? { state, enteredAt: at } : { state })
    .where(and(inWorkspace(callAgent.workspaceId, scope), eq(callAgent.id, callAgentId)));
}

export async function setCallAgentGate(db: Db | Tx, scope: WorkspaceScope, callAgentId: string, gate: AgentGateState) {
  await db
    .update(callAgent)
    .set({ gate })
    .where(and(inWorkspace(callAgent.workspaceId, scope), eq(callAgent.id, callAgentId)));
}

/**
 * #1214 (ADR-0138): a call inside a Room, by its id, in whatever workspace: a webhook of the call media carries no
 * session, and the name of the call's room, which only our own start gave, is what names the workspace. The signature
 * of the webhook was checked before.
 */
export async function dangerouslyFindCallById(db: Db, callId: string) {
  const [row] = await db.select(callColumns).from(call).where(eq(call.id, callId)).limit(1);
  return row && toCall(row);
}

export type CallInviteRecord = {
  id: string;
  uid: string;
  sequence: number;
  roomId: string;
  callId: string | null;
  startsAt: Date;
};

export async function findCallInvite(db: Db | Tx, scope: WorkspaceScope, agentId: string, uid: string) {
  const [row] = await db
    .select({
      id: callInvite.id,
      uid: callInvite.uid,
      sequence: callInvite.sequence,
      roomId: callInvite.roomId,
      callId: callInvite.callId,
      startsAt: callInvite.startsAt,
    })
    .from(callInvite)
    .where(and(inWorkspace(callInvite.workspaceId, scope), eq(callInvite.agentId, agentId), eq(callInvite.uid, uid)))
    .limit(1);
  return row satisfies CallInviteRecord | undefined;
}

/** The invite's latest version: inserted the first time, updated after; one row per agent and event. */
export async function saveCallInvite(
  db: Db | Tx,
  scope: WorkspaceScope,
  row: CallInviteRecord & { agentId: string; createdAt: Date },
) {
  await db
    .insert(callInvite)
    .values({ ...row, workspaceId: scope.workspaceId })
    .onConflictDoUpdate({
      target: [callInvite.workspaceId, callInvite.agentId, callInvite.uid],
      set: { sequence: row.sequence, callId: row.callId, startsAt: row.startsAt, roomId: row.roomId },
    });
}

/** #1043: the call's notes, written once: a second writer of the same call changes nothing and returns false. */
export async function saveCallNotes(db: Db | Tx, scope: WorkspaceScope, callId: string, notes: MeetingNotes) {
  const rows = await db
    .update(call)
    .set({ notes })
    .where(and(inWorkspace(call.workspaceId, scope), eq(call.id, callId), sql`${call.notes} is null`))
    .returning({ id: call.id });
  return rows.length > 0;
}

export async function findCallNotes(db: Db | Tx, scope: WorkspaceScope, callId: string): Promise<MeetingNotes | null> {
  const [row] = await db
    .select({ notes: call.notes })
    .from(call)
    .where(and(inWorkspace(call.workspaceId, scope), eq(call.id, callId)))
    .limit(1);
  return isNotes(row?.notes) ? row.notes : null;
}

/** Only `saveCallNotes` writes the column, from a `MeetingNotes`. */
function isNotes(value: unknown): value is MeetingNotes {
  return (
    value !== null &&
    typeof value === "object" &&
    "summary" in value &&
    typeof value.summary === "string" &&
    "tasks" in value &&
    Array.isArray(value.tasks) &&
    "decisions" in value &&
    Array.isArray(value.decisions) &&
    "openQuestions" in value &&
    Array.isArray(value.openQuestions)
  );
}

/**
 * #1216 (ADR-0140): the calls going on now, in every workspace, oldest first: the call's voice bridge has no session
 * and serves the calls of all of them; it gets only their ids. #1255: an external meeting's call too, whose audio the
 * meeting gateway carries into the call's room.
 */
export async function dangerouslyListActiveBridgedCalls(db: Db) {
  const rows = await db
    .select({ id: call.id })
    .from(call)
    .where(eq(call.state, "active"))
    .orderBy(asc(call.createdAt), asc(call.id));
  return rows.map((row) => row.id);
}

/**
 * #1270: the calls in an external meeting going on since before `startedBefore`, in every workspace: the sweep that
 * ends those whose meeting gateway is gone has no session. Only their ids and workspaces.
 */
export async function dangerouslyListActiveMeetingCalls(db: Db, startedBefore: Date) {
  return db
    .select({ id: call.id, workspaceId: call.workspaceId, createdAt: call.createdAt })
    .from(call)
    .where(and(eq(call.state, "active"), ne(call.platform, "livekit"), lt(call.createdAt, startedBefore)))
    .orderBy(asc(call.createdAt), asc(call.id));
}

/** #1339 (ADR-0155): when the call's workspace was seen out of credits, or null. */
export async function findCallCreditsOutAt(db: Db | Tx, scope: WorkspaceScope, callId: string): Promise<Date | null> {
  const [row] = await db
    .select({ creditsOutAt: call.creditsOutAt })
    .from(call)
    .where(and(inWorkspace(call.workspaceId, scope), eq(call.id, callId)))
    .limit(1);
  return row?.creditsOutAt ?? null;
}

/** #1339: marks an active call out of credits since `at`, once; true when this write marked it. */
export async function markCallCreditsOut(tx: Tx, scope: WorkspaceScope, callId: string, at: Date): Promise<boolean> {
  const marked = await tx
    .update(call)
    .set({ creditsOutAt: at })
    .where(
      and(
        inWorkspace(call.workspaceId, scope),
        eq(call.id, callId),
        eq(call.state, "active"),
        isNull(call.creditsOutAt),
      ),
    )
    .returning({ id: call.id });
  return marked.length > 0;
}

/** #1339: credits came back: the call keeps its agents again. */
export async function clearCallCreditsOut(db: Db, scope: WorkspaceScope, callId: string): Promise<void> {
  await db
    .update(call)
    .set({ creditsOutAt: null })
    .where(and(inWorkspace(call.workspaceId, scope), eq(call.id, callId), isNotNull(call.creditsOutAt)));
}
