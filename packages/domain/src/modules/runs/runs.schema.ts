import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agent, agentVersion } from "../agents/index.ts";
import { workspaceMember } from "../identity/index.ts";
import { room } from "../rooms/index.ts";

/**
 * One piece of work of an agent (#18): a person mentioned it in a message, and it answers that message. Never
 * deleted (ADR-0024). `status` goes queued → working → done; each change enters the Room's log as
 * `run.state_changed` in the same transaction. `outcome` says how a done run ended (#19), without its content.
 */
export const run = pgTable(
  "run",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    roomId: uuid("room_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    // The agent's version when the run was asked for: an edit made later does not change what this run uses.
    agentVersionId: uuid("agent_version_id").notNull(),
    // The seq of the message that asked for the run: the context sent to the model ends there.
    triggerSeq: bigint("trigger_seq", { mode: "number" }).notNull(),
    requestedBy: uuid("requested_by").notNull(),
    status: text("status").notNull(),
    // Set from deps.clock, not by the database default: tests control it.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    // #19: posted, or why the reply did not enter the Room. Empty while the run is not done, and for the runs done
    // before #19, which ended without posting.
    outcome: text("outcome"),
  },
  (table) => [
    foreignKey({
      name: "run_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    foreignKey({
      name: "run_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    // The version is one of this agent's own.
    foreignKey({
      name: "run_agent_version_fk",
      columns: [table.agentId, table.agentVersionId],
      foreignColumns: [agentVersion.agentId, agentVersion.id],
    }),
    foreignKey({
      name: "run_requested_by_fk",
      columns: [table.workspaceId, table.requestedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // #18: the same message processed twice asks the same agent once. The database guarantees it, not the code.
    uniqueIndex("run_room_id_trigger_seq_agent_id_key").on(table.roomId, table.triggerSeq, table.agentId),
    // The search for runs stuck in queued or working, which stays small: done is where runs end.
    index("run_unfinished_created_at_idx").on(table.createdAt).where(sql`${table.status} in ('queued', 'working')`),
    check("run_status_check", sql`${table.status} in ('queued', 'working', 'done')`),
    check("run_started_at_check", sql`(${table.status} = 'queued') = (${table.startedAt} is null)`),
    check("run_finished_at_check", sql`(${table.status} = 'done') = (${table.finishedAt} is not null)`),
    check(
      "run_outcome_check",
      sql`${table.outcome} is null or (${table.status} = 'done' and ${table.outcome} in ('posted', 'requester_lost_access', 'agent_not_in_room', 'held'))`,
    ),
    check("run_trigger_seq_check", sql`${table.triggerSeq} > 0`),
  ],
);
