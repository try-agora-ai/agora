export const USER = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
export const WORKSPACE = {
  id: "workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5",
  name: "Acme",
  slug: "acme-1a2b3c",
};
export const SIGNED_IN = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "owner" } } };
export const NO_ROOMS = { status: 200, body: { rooms: [] } };

export const ROOM_A = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
  name: "Product launch",
  createdAt: "2026-10-02T10:00:00.000Z",
};
export const ROOM_B = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2",
  name: "Design team",
  createdAt: "2026-10-01T10:00:00.000Z",
};
export const ROOM_NEW = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c3",
  name: "Launch plan",
  createdAt: "2026-10-03T10:00:00.000Z",
};
export const ROOMS = { status: 200, body: { rooms: [ROOM_A, ROOM_B] } };
/** The flags the API answers a Room's admin with (#420), for a fake reading of the Room. */
export const ADMIN_FLAGS = {
  canRename: true,
  canManageMembers: true,
  canManageAgents: true,
  canManageCollections: true,
};
export const roomDetail = (room: typeof ROOM_A) => ({
  status: 200,
  body: { ...room, members: [{ userId: USER.id, name: USER.name, role: "admin" }], ...ADMIN_FLAGS },
});
/** The Room as the API reads it for `userId` (#420): the admin flags when the fixture makes them an active admin. */
export const roomAs = <R extends { members: Array<{ userId: string; role: string; status?: string }> }>(
  room: R,
  userId: string,
) =>
  room.members.some((member) => member.userId === userId && member.role === "admin" && member.status !== "suspended")
    ? { ...room, ...ADMIN_FLAGS }
    : room;
export const NO_EVENTS = { status: 200, body: { events: [], lastSeq: 0 } };
