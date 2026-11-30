import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { canAppearInRoom, canPostMessage } from "../policy/index.ts";
import { appendEvent, type EventIdConflict } from "./append-event.ts";
import { noticeDirectMessage } from "./direct-message-notice.ts";
import { pushMentions } from "./push-mentions.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";
import { announceMention, announceRoomEvent } from "./room-channel.ts";
import type { Mention, MentionSpan, RoomEvent } from "./room-event.ts";
import { findActiveMemberships, findEventByEventId, listRoomAgentIds, wasSuspendedAfter } from "./rooms.repo.ts";

const MAX_TEXT_LENGTH = 20_000;

/**
 * #383: why the Room Orchestrator refuses a message that calls agents, decided by whoever posts it (`admit`): more
 * agents than a message may call, or an agent whose requests waiting in the Room are at their cap.
 */
export type AgentRequestRefusal =
  | { code: "too_many_agents" }
  | { code: "agent_queue_full"; agentId: string }
  /** ADR-0151: only for a Routine's scheduled firing, which asks it: the workspace has no credits for a Run. */
  | { code: "out_of_credits" }
  /** #1349 (ADR-0152): the same, the workspace's plan held. */
  | { code: "plan_held" };

type PostMessageError =
  | RoomNotFound
  | { code: "rate_limited"; retryAfterSeconds: number }
  | AgentRequestRefusal
  | EventIdConflict
  | { code: "not_a_member" }
  | { code: "message_text_required" }
  | { code: "message_text_too_long" }
  | { code: "suspended_since_opened" }
  | { code: "room_archived" }
  | { code: "attachment_not_found" }
  | { code: "mention_not_available"; mention: Mention };

/**
 * The first mention that cannot be made in the Room now: an agent not in it or archived in the catalog, or a person
 * who does not appear in it, as an Owner who only reads it (#21). Read under the Room's lock, so an agent removed or a
 * person who left at the same time is either still there for the whole message or already gone (#17).
 */
async function unavailableMention(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  mentions: Mention[],
): Promise<Mention | undefined> {
  if (mentions.length === 0) return undefined;
  const agentIds = mentions.filter((mention) => mention.type === "agent").map((mention) => mention.id);
  const userIds = mentions.filter((mention) => mention.type === "user").map((mention) => mention.id);
  const inRoom = new Set(agentIds.length > 0 ? await listRoomAgentIds(tx, auth, roomId) : []);
  const agents = await findAgentSummaries(tx, auth, agentIds);
  const memberships = await findActiveMemberships(tx, auth, roomId, userIds);
  return mentions.find((mention) =>
    mention.type === "agent"
      ? !inRoom.has(mention.id) || agents.get(mention.id)?.archived !== false
      : // The rule reads only the facts of the person named; the author is who asks.
        !canAppearInRoom(auth, { membership: memberships.get(mention.id) ?? null }),
  );
}

/**
 * An active member writes a message in the Room. An Owner who reads it without being a member sees it but does not
 * write: `not_a_member`, until they join (#21); anyone else who cannot read it gets `room_not_found`. `eventId` comes
 * from the client: a retry with the same one returns the stored message (`resent: true`) instead of writing it twice,
 * and only to its author (#162). `mentions` are ids the client resolved; the text is never read to find who was called
 * (#17), and a mention that cannot be made refuses the whole message. `openedAtSeq`: the Room's last seq when the
 * author read the Room they wrote it in; suspended after it, they wrote it before a suspension, and it is refused even
 * once they are back (#365, #3 P5). Nothing runs here: a mentioned agent is called by
 * the run of #18, which reads the stored mentions.
 */
export async function postMessage(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "messageAttachments"> & { webPush?: Deps["webPush"] },
  auth: AuthContext,
  input: {
    roomId: string;
    eventId: string;
    text: string;
    mentions?: Mention[];
    mentionSpans?: MentionSpan[];
    /** #709: files sent to the Room before, by `uploadAttachment`. */
    attachments?: string[] | undefined;
    openedAtSeq?: number | undefined;
    /** ADR-0123: the Routine that sends this request in its creator's name; the Room shows the mark. */
    routine?: { id: string; name: string } | undefined;
  },
  /**
   * #383: the Room Orchestrator, under the Room's lock and in the message's transaction, neither run for a resend:
   * `admit`, once every mention is found available, refuses the whole message for the agents it calls; `queue`, once
   * the message is inserted, writes the runs it asks for, and gives the seqs of their events, announced with it.
   */
  orchestrator?: {
    /** ADR-0026: the locks that come before the Room's, in the message's transaction. */
    before?: ((tx: Tx) => Promise<void>) | undefined;
    admit: (tx: Tx, mentions: Mention[]) => Promise<AgentRequestRefusal | RoomNotFound | undefined>;
    queue: (tx: Tx, event: RoomEvent) => Promise<number[]>;
    onCommitted?: ((at: number) => void) | undefined;
  },
): Promise<Result<{ event: RoomEvent; resent: boolean }, PostMessageError>> {
  const text = input.text.trim();
  // #709: a message of files only needs no text.
  if (text === "" && !input.attachments?.length) return err({ code: "message_text_required" });
  if (text.length > MAX_TEXT_LENGTH) return err({ code: "message_text_too_long" });
  // The places of the mentions are in the text as trimmed; the contract already trims, so this is usually 0.
  const lead = input.text.length - input.text.trimStart().length;
  const mentions = input.mentions ?? [];
  const mentionSpans = (input.mentionSpans ?? []).map((span) => ({
    ...span,
    start: span.start - lead,
    end: span.end - lead,
  }));

  // Who may write is decided before the Room is locked and again under the lock (#162), with the same answers.
  const authorize = async (db: Db | Tx) => {
    const access = await requireRoomAccess({ db, logger: deps.logger }, auth, input.roomId);
    if (!access.ok) return access;
    if (canPostMessage(auth, access.value)) {
      // #439: an archived Room is read-only until an admin restores it: no message, so no mention either.
      return access.value.archived ? err({ code: "room_archived" } as const) : ok(access.value);
    }
    // The source of the log of refused writes (#21): ids only.
    deps.logger.info("room write refused", {
      reason: "not_a_member",
      roomId: toPublicId("room", input.roomId),
      userId: toPublicId("user", auth.userId),
    });
    return err({ code: "not_a_member" } as const);
  };
  const allowed = await authorize(deps.db);
  if (!allowed.ok) return allowed;
  // #709: read before the Room is locked, since the Connectors are another service; a file is never taken back.
  const attachmentIds = [...new Set(input.attachments ?? [])];
  const found = await deps.messageAttachments.findAttachments(auth.workspaceId, input.roomId, attachmentIds);
  if (found.length !== attachmentIds.length) return err({ code: "attachment_not_found" });
  const attachments = attachmentIds.flatMap((id) =>
    found.filter((one) => one.id === id).map(({ name, kind, sizeBytes }) => ({ id, name, kind, sizeBytes })),
  );
  // ADR-0086: count before opening a database transaction. A resend of a stored event spends no quota.
  if (allowed.value.kind === "personal" && !(await findEventByEventId(deps.db, auth, input.roomId, input.eventId))) {
    const hits = await deps.redis.countInWindow(`personal-message-limit:${auth.workspaceId}:${auth.userId}`, 60);
    if (hits.count > 100) return err({ code: "rate_limited", retryAfterSeconds: hits.secondsLeft });
  }
  const ids = { roomId: toPublicId("room", input.roomId), authorId: toPublicId("user", auth.userId) };
  let queuedSeqs: number[] = [];
  const outcome = await appendEvent<PostMessageError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "message.posted",
      author: { type: "user", id: auth.userId },
      // Without mentions, the payload is as it was before #17: the log's format only grows (skill arquitetura).
      payload: {
        text,
        ...(mentions.length > 0 && { mentions, mentionSpans }),
        ...(attachments.length > 0 && { attachments }),
        ...(input.routine && { routine: input.routine }),
      },
    },
    {
      ...(orchestrator?.before && { before: orchestrator.before }),
      authorize,
      onCommitted: orchestrator?.onCommitted,
      change: async (tx) => {
        // #365: under the Room's lock, so a suspension being written either is in the log already or comes after this.
        const { openedAtSeq } = input;
        if (
          openedAtSeq !== undefined &&
          (await wasSuspendedAfter(tx, auth, { roomId: input.roomId, userId: auth.userId, seq: openedAtSeq }))
        ) {
          deps.logger.info("room write refused", { ...ids, reason: "suspended_since_opened" });
          return err({ code: "suspended_since_opened" });
        }
        const refused = await unavailableMention(tx, auth, input.roomId, mentions);
        if (refused) return err({ code: "mention_not_available", mention: refused });
        const refusal = await orchestrator?.admit(tx, mentions);
        return refusal ? err(refusal) : ok(undefined);
      },
      after: orchestrator
        ? async (tx, event) => {
            queuedSeqs = await orchestrator.queue(tx, event);
          }
        : undefined,
    },
  );
  if (!outcome.ok) {
    if (outcome.error.code === "too_many_agents" || outcome.error.code === "agent_queue_full") {
      // ADR-0014: ids only, never the text. The source of the count of messages refused, by reason (#383).
      deps.logger.info("room message refused", {
        ...ids,
        reason: outcome.error.code,
        ...(outcome.error.code === "agent_queue_full" && { agentId: toPublicId("agent", outcome.error.agentId) }),
      });
    }
    if (outcome.error.code === "mention_not_available") {
      // ADR-0014: ids only, never the text.
      const { mention } = outcome.error;
      deps.logger.info("room mention refused", {
        ...ids,
        mention: toPublicId(mention.type, mention.id),
        reason: mention.type === "agent" ? "agent_not_available" : "person_not_in_room",
      });
    }
    return outcome;
  }
  const { event, resent } = outcome.value;
  if (resent) return outcome;
  for (const seq of queuedSeqs) await announceRoomEvent(deps, { roomId: input.roomId, seq });
  const agentMentions = mentions.filter((mention) => mention.type === "agent").length;
  // The source of the metric of messages that mention an agent, by Room.
  if (agentMentions > 0) deps.logger.info("room message mentioned agents", { ...ids, seq: event.seq, agentMentions });
  // #1161: in a direct message every message is for the other person, mention or not: one notice, not two.
  if (allowed.value.kind === "direct") {
    await noticeDirectMessage(deps, auth, input.roomId);
    return outcome;
  }
  const mentioned: string[] = [];
  for (const mention of mentions) {
    // Mentioning oneself leaves no mark.
    if (mention.type === "user" && mention.id !== auth.userId) {
      await announceMention(deps, { userId: mention.id, roomId: input.roomId, seq: event.seq });
      mentioned.push(mention.id);
    }
  }
  // ADR-0124: and a browser notification to whoever does not have the app open.
  await pushMentions(deps, auth, { roomId: input.roomId, userIds: mentioned });
  return outcome;
}
