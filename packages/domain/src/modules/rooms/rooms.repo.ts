import { and, asc, desc, eq } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { room, roomMember } from "./rooms.schema.ts";

export type RoomRole = "admin" | "member";
type RoomMemberStatus = "active";

export type RoomView = { id: string; name: string; createdAt: Date };
export type Membership = { role: RoomRole; status: RoomMemberStatus };

const asRole = (role: string): RoomRole => {
  // The check constraint on room_member.role allows only these two.
  if (role === "admin" || role === "member") return role;
  throw new Error(`room_member.role has an unknown value: ${role}`);
};

const asStatus = (status: string): RoomMemberStatus => {
  if (status === "active") return status;
  throw new Error(`room_member.status has an unknown value: ${status}`);
};

export async function insertRoom(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; name: string; createdAt: Date },
): Promise<RoomView> {
  const [row] = await tx
    .insert(room)
    .values({ ...values, workspaceId: auth.workspaceId, createdBy: auth.userId })
    .returning({ id: room.id, name: room.name, createdAt: room.createdAt });
  if (!row) throw new Error("insert into room returned no row");
  return row;
}

export async function insertMember(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; roomId: string; userId: string; role: RoomRole; status: RoomMemberStatus; createdAt: Date },
): Promise<void> {
  await tx.insert(roomMember).values({ ...values, workspaceId: auth.workspaceId });
}

/** The Room in the caller's workspace and the caller's membership in it (`null` when not a member). */
export async function findRoomWithMembership(
  db: Db,
  auth: AuthContext,
  roomId: string,
): Promise<{ room: RoomView; membership: Membership | null } | undefined> {
  const [row] = await db
    .select({
      id: room.id,
      name: room.name,
      createdAt: room.createdAt,
      role: roomMember.role,
      status: roomMember.status,
    })
    .from(room)
    .leftJoin(
      roomMember,
      and(
        eq(roomMember.roomId, room.id),
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
      ),
    )
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)))
    .limit(1);
  if (!row) return undefined;
  const membership = row.role && row.status ? { role: asRole(row.role), status: asStatus(row.status) } : null;
  return { room: { id: row.id, name: row.name, createdAt: row.createdAt }, membership };
}

/** The Rooms the caller is an active member of, the most recent activity first (for now, the creation). */
export async function listRoomsOfCaller(db: Db, auth: AuthContext): Promise<RoomView[]> {
  return db
    .select({ id: room.id, name: room.name, createdAt: room.createdAt })
    .from(roomMember)
    .innerJoin(room, and(eq(room.id, roomMember.roomId), eq(room.workspaceId, roomMember.workspaceId)))
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
        eq(roomMember.status, "active"),
      ),
    )
    .orderBy(desc(room.createdAt), desc(room.id));
}

export async function listMembers(
  db: Db,
  auth: AuthContext,
  roomId: string,
): Promise<Array<{ userId: string; role: RoomRole }>> {
  const rows = await db
    .select({ userId: roomMember.userId, role: roomMember.role })
    .from(roomMember)
    .where(
      and(inWorkspace(roomMember.workspaceId, auth), eq(roomMember.roomId, roomId), eq(roomMember.status, "active")),
    )
    .orderBy(asc(roomMember.createdAt), asc(roomMember.id));
  return rows.map((row) => ({ userId: row.userId, role: asRole(row.role) }));
}
