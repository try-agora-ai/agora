import type { makeTestDeps } from "./deps.ts";
import { testWorker } from "./worker.ts";

/**
 * Puts a signed-in person of the Room's workspace in the Room as an active member. Adding members is not built
 * yet, so the row is written directly.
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
