import { and, desc, eq } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { agent } from "../agents/index.ts";
import { room } from "../rooms/index.ts";
import { tool, toolRequest } from "./library.schema.ts";

// #1405: the only functions that touch `tool_request`, each limited to the caller's workspace.

export type ToolRequestStatus = "pending" | "accepted" | "declined";

export type ToolRequestRecord = {
  id: string;
  roomId: string;
  agentId: string;
  toolId: string;
  status: ToolRequestStatus;
  /** The Tool's audience now: who may see the request depends on it. */
  toolAudienceCollectionId: string | null;
};

const asStatus = (status: string): ToolRequestStatus =>
  // The check constraint on tool_request.status allows only these three.
  status === "accepted" || status === "declined" ? status : "pending";

/** The last request of the agent for the Tool that is pending or declined, in any Room: what a new request meets. */
export async function findOpenOrDeclinedRequest(
  tx: Tx,
  auth: AuthContext,
  input: { agentId: string; toolId: string },
): Promise<"pending" | "declined" | undefined> {
  const [row] = await tx
    .select({ status: toolRequest.status })
    .from(toolRequest)
    .where(
      and(
        inWorkspace(toolRequest.workspaceId, auth),
        eq(toolRequest.agentId, input.agentId),
        eq(toolRequest.toolId, input.toolId),
      ),
    )
    .orderBy(desc(toolRequest.createdAt), desc(toolRequest.id))
    .limit(1);
  const status = row && asStatus(row.status);
  return status === "accepted" ? undefined : status;
}

/**
 * Writes a pending request; `false` when the agent already has one pending for the Tool, which another Room wrote at
 * the same time: the unique index `tool_request_pending_key` decides, not a read before.
 */
export async function insertToolRequest(
  tx: Tx,
  auth: AuthContext,
  input: { id: string; roomId: string; agentId: string; toolId: string; reason: string; now: Date },
): Promise<boolean> {
  const rows = await tx
    .insert(toolRequest)
    .values({
      id: input.id,
      workspaceId: auth.workspaceId,
      roomId: input.roomId,
      agentId: input.agentId,
      toolId: input.toolId,
      requestedBy: auth.userId,
      reason: input.reason,
      status: "pending",
      createdAt: input.now,
    })
    .onConflictDoNothing()
    .returning({ id: toolRequest.id });
  return rows.length > 0;
}

export async function findToolRequest(
  db: Db | Tx,
  auth: AuthContext,
  toolRequestId: string,
): Promise<ToolRequestRecord | undefined> {
  const [row] = await db
    .select({
      id: toolRequest.id,
      roomId: toolRequest.roomId,
      agentId: toolRequest.agentId,
      toolId: toolRequest.toolId,
      status: toolRequest.status,
      toolAudienceCollectionId: tool.audienceCollectionId,
    })
    .from(toolRequest)
    .innerJoin(tool, and(eq(tool.workspaceId, toolRequest.workspaceId), eq(tool.id, toolRequest.toolId)))
    .where(and(inWorkspace(toolRequest.workspaceId, auth), eq(toolRequest.id, toolRequestId)));
  return row && { ...row, status: asStatus(row.status) };
}

/** The `seq` of the request's `tool_request.created`, written in the event's transaction right after it. */
export async function setToolRequestRoomSeq(tx: Tx, auth: AuthContext, toolRequestId: string, seq: number) {
  await tx
    .update(toolRequest)
    .set({ roomSeq: seq })
    .where(and(inWorkspace(toolRequest.workspaceId, auth), eq(toolRequest.id, toolRequestId)));
}

/** The one decision of a pending request; `false` when it was decided already. */
export async function decideToolRequestRow(
  tx: Tx,
  auth: AuthContext,
  input: { toolRequestId: string; status: "accepted" | "declined"; now: Date },
): Promise<boolean> {
  const rows = await tx
    .update(toolRequest)
    .set({ status: input.status, decidedBy: auth.userId, decidedAt: input.now })
    .where(
      and(
        inWorkspace(toolRequest.workspaceId, auth),
        eq(toolRequest.id, input.toolRequestId),
        eq(toolRequest.status, "pending"),
      ),
    )
    .returning({ id: toolRequest.id });
  return rows.length > 0;
}

/** The requests of a Room, newest first, with the names of their agent and Tool as they are now. */
export async function listRoomToolRequestRows(db: Db | Tx, auth: AuthContext, roomId: string) {
  return db
    .select({
      id: toolRequest.id,
      agentId: toolRequest.agentId,
      agentName: agent.name,
      toolId: toolRequest.toolId,
      toolName: tool.name,
      toolAudienceCollectionId: tool.audienceCollectionId,
      roomSeq: toolRequest.roomSeq,
      reason: toolRequest.reason,
      status: toolRequest.status,
      decidedBy: toolRequest.decidedBy,
      createdAt: toolRequest.createdAt,
    })
    .from(toolRequest)
    .innerJoin(agent, and(eq(agent.workspaceId, toolRequest.workspaceId), eq(agent.id, toolRequest.agentId)))
    .innerJoin(tool, and(eq(tool.workspaceId, toolRequest.workspaceId), eq(tool.id, toolRequest.toolId)))
    .where(and(inWorkspace(toolRequest.workspaceId, auth), eq(toolRequest.roomId, roomId)))
    .orderBy(desc(toolRequest.createdAt), desc(toolRequest.id))
    .then((rows) => rows.map((row) => ({ ...row, status: asStatus(row.status) })));
}

/** The pending requests of the workspace, newest first, with their Room, agent and Tool by name; never the reason. */
export async function listPendingToolRequestRows(db: Db | Tx, auth: AuthContext) {
  return db
    .select({
      id: toolRequest.id,
      agentId: toolRequest.agentId,
      agentName: agent.name,
      toolId: toolRequest.toolId,
      toolName: tool.name,
      roomId: toolRequest.roomId,
      roomName: room.name,
      createdAt: toolRequest.createdAt,
    })
    .from(toolRequest)
    .innerJoin(agent, and(eq(agent.workspaceId, toolRequest.workspaceId), eq(agent.id, toolRequest.agentId)))
    .innerJoin(tool, and(eq(tool.workspaceId, toolRequest.workspaceId), eq(tool.id, toolRequest.toolId)))
    .innerJoin(room, and(eq(room.workspaceId, toolRequest.workspaceId), eq(room.id, toolRequest.roomId)))
    .where(and(inWorkspace(toolRequest.workspaceId, auth), eq(toolRequest.status, "pending")))
    .orderBy(desc(toolRequest.createdAt), desc(toolRequest.id));
}
