import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { pushNotice } from "../notifications/index.ts";
import { announceDirectMessage } from "./room-channel.ts";
import { listMembers } from "./rooms.repo.ts";

/**
 * #1161: every message of a person in a direct message is for the other one. After the commit, the other person, while
 * an active member, is told on their channel, which reads "Waiting on you" and the list of direct messages again, and,
 * away from the app, gets a browser notification with who wrote and the kind only (ADR-0124). Nobody else: neither
 * the Owner nor the Manager reads a direct message (ADR-0135).
 */
export async function noticeDirectMessage(
  deps: Pick<Deps, "db" | "redis" | "logger" | "clock"> & { webPush?: Deps["webPush"] },
  auth: AuthContext,
  roomId: string,
): Promise<void> {
  try {
    await tellTheOther(deps, auth, roomId);
  } catch (error) {
    // The message is stored already: a notice lost here never fails its author, and the next reading recovers it.
    // ADR-0014: ids only.
    deps.logger.warn("direct message notice failed", { roomId: toPublicId("room", roomId), ...errorFields(error) });
  }
}

async function tellTheOther(
  deps: Pick<Deps, "db" | "redis" | "logger" | "clock"> & { webPush?: Deps["webPush"] },
  auth: AuthContext,
  roomId: string,
): Promise<void> {
  const others = (await listMembers(deps.db, auth, roomId))
    .map((member) => member.userId)
    .filter((userId) => userId !== auth.userId);
  if (others.length === 0) return;
  await announceDirectMessage(deps, roomId, others);
  if (!deps.webPush) return;
  const names = await findPeopleNamesEverInWorkspace(deps.db, auth, [auth.userId]);
  await pushNotice(deps, auth, others, {
    kind: "direct_message",
    actorName: names.get(auth.userId) ?? "Someone",
    roomId,
    roomName: null,
  });
}
