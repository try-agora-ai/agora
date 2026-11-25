import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agent } from "../agents/index.ts";
import { user } from "../identity/index.ts";
import { room } from "../rooms/index.ts";

/**
 * #1043: a call of a Room, started by a person who is the requester of every run of the call. One active call per
 * Room. #1214 (ADR-0138): `livekit` is a call inside the Room, in a room of the media server named after the call, and
 * has no meeting link. #1230 (ADR-0143): `google_meet`, `zoom` and `teams` are external meetings, whose link is kept
 * here, never in the Room's log.
 */
export const call = pgTable(
  "call",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    roomId: uuid("room_id").notNull(),
    startedBy: uuid("started_by").notNull(),
    meetingUrl: text("meeting_url"),
    platform: text("platform").notNull(),
    state: text("state").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** The notes written from the transcript when the call ended (`MeetingNotes`); null before, or with no line. */
    notes: jsonb("notes"),
    /**
     * #1339: when the call's workspace was first seen out of credits with `BILLING_ENFORCEMENT=on`; the agents leave the
     * call 5 minutes after it. Cleared when credits come back first.
     */
    creditsOutAt: timestamp("credits_out_at", { withTimezone: true }),
  },
  (table) => [
    unique("call_workspace_id_id_key").on(table.workspaceId, table.id),
    foreignKey({
      name: "call_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }).onDelete("cascade"),
    foreignKey({ name: "call_started_by_fk", columns: [table.startedBy], foreignColumns: [user.id] }),
    uniqueIndex("call_room_id_active_key").on(table.roomId).where(sql`${table.state} = 'active'`),
    check("call_platform_check", sql`${table.platform} in ('google_meet', 'livekit', 'zoom', 'teams')`),
    check("call_meeting_url_check", sql`(${table.platform} <> 'livekit') = (${table.meetingUrl} is not null)`),
    check("call_state_check", sql`${table.state} in ('active', 'ended')`),
    check("call_ended_at_check", sql`(${table.state} = 'ended') = (${table.endedAt} is not null)`),
  ],
);

/**
 * #1043: an agent in a call, through a bot of its own. `gate` is the participation gate's state of the agent in this
 * call (silenced until, raised hand, entries, pending question, last spoke), which only the call's workflow changes.
 */
export const callAgent = pgTable(
  "call_agent",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    callId: uuid("call_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    botRef: text("bot_ref"),
    state: text("state").notNull(),
    gate: jsonb("gate").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /**
     * #1370 (ADR-0165): when the agent last came into the call (the media server said it joined); null before. A call
     * left forgotten counts its silence from here.
     */
    enteredAt: timestamp("entered_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "call_agent_call_fk",
      columns: [table.workspaceId, table.callId],
      foreignColumns: [call.workspaceId, call.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "call_agent_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    unique("call_agent_call_id_agent_id_key").on(table.callId, table.agentId),
    uniqueIndex("call_agent_bot_ref_key").on(table.botRef),
    check("call_agent_state_check", sql`${table.state} in ('joining', 'waiting_room', 'in_call', 'left', 'failed')`),
  ],
);

/**
 * #1043 (F8): a calendar event an agent was invited to, by the event's own id (`UID`) and version (`SEQUENCE`): the
 * Room made for the meeting, and the call its bot is scheduled for. A new version reschedules it; a cancellation ends
 * the call.
 */
export const callInvite = pgTable(
  "call_invite",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    uid: text("uid").notNull(),
    sequence: integer("sequence").notNull(),
    roomId: uuid("room_id").notNull(),
    callId: uuid("call_id"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("call_invite_workspace_id_agent_id_uid_key").on(table.workspaceId, table.agentId, table.uid),
    foreignKey({
      name: "call_invite_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "call_invite_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    foreignKey({
      name: "call_invite_call_fk",
      columns: [table.workspaceId, table.callId],
      foreignColumns: [call.workspaceId, call.id],
    }),
  ],
);
