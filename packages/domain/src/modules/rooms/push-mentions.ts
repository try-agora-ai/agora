import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { pushNotice } from "../notifications/index.ts";
import { findRoomName } from "./rooms.repo.ts";

/**
 * ADR-0124: a browser notification to each person a message mentions, after the commit: "Ana mentioned you in
 * #weekly-sync". Who wrote and the Room's name, never the message. The mention was checked under the Room's lock,
 * so each of them was an active member then.
 */
export async function pushMentions(
  deps: Pick<Deps, "db" | "redis" | "logger" | "clock"> & { webPush?: Deps["webPush"] },
  auth: AuthContext,
  input: { roomId: string; userIds: string[] },
): Promise<void> {
  if (!deps.webPush || input.userIds.length === 0) return;
  const [names, roomName] = await Promise.all([
    findPeopleNamesEverInWorkspace(deps.db, auth, [auth.userId]),
    findRoomName(deps.db, auth, input.roomId),
  ]);
  await pushNotice(deps, auth, input.userIds, {
    kind: "mention",
    actorName: names.get(auth.userId) ?? "Someone",
    roomId: input.roomId,
    roomName: roomName ?? null,
  });
}
