import type { makeTestDeps } from "./deps.ts";
import { testWorker } from "./worker.ts";

/**
 * Puts a signed-in person of the Room's workspace in the Room as an active member, writing the row directly: a
 * shortcut for tests about something else, without the `member.added` event that `addRoomMember` writes.
 */
export async function joinRoom(
  deps: Pick<ReturnType<typeof makeTestDeps>, "identity">,
  session: Headers,
  roomId: string,
): Promise<void> {
  const current = await deps.identity.readSession(session);
  if (!current) throw new Error("joinRoom: the session is not signed in");
  await testWorker().db.$client.query(
    `insert into room_member (id, workspace_id, room_id, user_id, role, status, created_at)
     select gen_random_uuid(), workspace_id, id, $2, 'member', 'active', now() from room where id = $1`,
    [roomId, current.user.id],
  );
}

/**
 * Takes a person out of the Room by marking the row removed directly (ADR-0024), without the `member.removed` event that
 * `removeRoomMember` writes; what the realtime tests need is only that the person is no longer an active member.
 */
export async function leaveRoom(
  deps: Pick<ReturnType<typeof makeTestDeps>, "identity">,
  session: Headers,
  roomId: string,
): Promise<void> {
  const current = await deps.identity.readSession(session);
  if (!current) throw new Error("leaveRoom: the session is not signed in");
  await testWorker().db.$client.query(
    `update room_member set status = 'removed', removed_at = now()
     where room_id = $1 and user_id = $2 and status = 'active'`,
    [roomId, current.user.id],
  );
}
