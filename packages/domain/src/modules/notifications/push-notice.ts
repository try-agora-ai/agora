import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import type { PushMessage } from "../../ports/web-push.ts";
import { isActiveInApp } from "./app-activity.ts";
import { findPushSubscriptions, revokePushSubscription } from "./notifications.repo.ts";

/**
 * ADR-0124: what a browser notification is about. `approval`: an agent asks for a decision the person may take;
 * `agent_waiting`: the run the person asked for waits on them; `mention`: someone mentioned them.
 */
type PushNoticeKind = "approval" | "agent_waiting" | "mention";

export type PushNotice = {
  kind: PushNoticeKind;
  /** Who: the agent that asks, or the person who mentioned. */
  actorName: string;
  roomId: string;
  /** `null` for a personal conversation, which has no name to show. */
  roomName: string | null;
};

type NoticeDeps = Pick<Deps, "db" | "redis" | "logger" | "clock"> & { webPush?: Deps["webPush"] };

/**
 * ADR-0124: the text is generic by rule: who, what kind, which Room. Never the message, the request's arguments nor
 * anything the Room holds, because the push service and the device's lock screen are outside the product.
 */
function pushMessageOf(notice: PushNotice): PushMessage {
  const where = notice.roomName === null ? "your conversation" : `#${notice.roomName}`;
  const body =
    notice.kind === "approval"
      ? `${notice.actorName} needs your approval in ${where}`
      : notice.kind === "agent_waiting"
        ? `${notice.actorName} is waiting on you in ${where}`
        : `${notice.actorName} mentioned you in ${where}`;
  const roomId = toPublicId("room", notice.roomId);
  return {
    title: "Agora",
    body,
    url: notice.roomName === null ? `/conversations/${roomId}` : `/rooms/${roomId}`,
    tag: `${notice.kind}:${roomId}`,
  };
}

/**
 * ADR-0124: sends the notice to every subscribed browser of these people who does not have the app open. After the
 * commit, never inside a transaction: the push service is outside. A failure is logged with ids only and never fails
 * the caller: the inbox has it anyway. A subscription the service says is gone is forgotten. Answers how many were sent.
 */
export async function pushNotice(
  deps: NoticeDeps,
  auth: WorkspaceScope,
  userIds: string[],
  notice: PushNotice,
): Promise<number> {
  const { webPush } = deps;
  if (!webPush || userIds.length === 0) return 0;
  const ids = { roomId: toPublicId("room", notice.roomId), kind: notice.kind };
  try {
    const away: string[] = [];
    for (const userId of new Set(userIds)) if (!(await isActiveInApp(deps, userId))) away.push(userId);
    const targets = await findPushSubscriptions(deps.db, auth, away);
    const message = pushMessageOf(notice);
    const sent = await Promise.all(
      targets.map(async (target) => {
        try {
          const answer = await webPush.send(target, message);
          if (answer === "gone") await revokePushSubscription(deps.db, auth, target.endpoint, deps.clock.now());
          return answer === "sent" ? 1 : 0;
        } catch (error) {
          // ADR-0014, ADR-0124: ids only; the endpoint identifies a device, so it stays out too.
          deps.logger.warn("push notification failed", { ...ids, ...errorFields(error) });
          return 0;
        }
      }),
    );
    const count = sent.reduce<number>((sum, one) => sum + one, 0);
    // The source of the count of notifications sent, by kind; no person, no Room's name.
    if (count > 0) deps.logger.info("push notifications sent", { ...ids, count });
    return count;
  } catch (error) {
    deps.logger.warn("push notification failed", { ...ids, ...errorFields(error) });
    return 0;
  }
}
