import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { findActiveToolNames, findToolAccountMode } from "../library/index.ts";
import { canDecideApproval } from "../policy/index.ts";
import { listActiveRoomsOfCaller, listAttentionEventsOfCaller, listPendingMentionsOfCaller } from "../rooms/index.ts";
import { listPendingApprovalsIn } from "./approvals.repo.ts";
import { findDismissedRunIds } from "./runs.repo.ts";

/** Where an item is: a Room by its name, or the person's own conversation, which has none to show. */
type Place = { roomId: string; roomName: string | null };
type Named = { id: string; name: string };

/** ADR-0126: an approval the person may decide, of a run someone else asked for. */
type ApprovalWaiting = Place & {
  approvalId: string;
  agent: Named;
  requestedBy: Named;
  toolName: string | null;
  operation: string;
  createdAt: Date;
  expiresAt: Date;
};

/** ADR-0126: a run the person asked for waits on them: a decision only they take, or their own account. */
type AgentWaiting = Place & {
  approvalId: string;
  agent: Named;
  kind: "write" | "account";
  toolName: string | null;
  operation: string;
  createdAt: Date;
  expiresAt: Date;
};

/** ADR-0126: the runs the person asked for that failed, one item per Room and agent, until tried again or answered. */
type FailedRuns = Place & {
  agent: Named;
  /** How the most recent one ended. */
  status: "failed" | "limit_reached";
  /** The most recent one: what "Retry" launches again. */
  runId: string;
  count: number;
  lastAt: Date;
};

/**
 * #1156: a message that names the person directly, by someone else, not read yet nor answered: the Room and who named
 * them, never what was written.
 */
type MentionWaiting = Place & {
  seq: number;
  mentionedBy: Named & { type: "user" | "agent" };
  createdAt: Date;
};

/** ADR-0126: replies to the person and mentions of them in one Room, told as a one-line story. */
type RoomUpdates = Place & {
  /** The Room's last seq: how far "Mark all read" reads it. */
  lastSeq: number;
  /** Where the person stopped reading, or `null` when they read it all. */
  firstUnreadSeq: number | null;
  /** How many came since the person last read the Room; 0 for a Room already read (shown under "Earlier"). */
  unread: number;
  /** How many the story is about: those not yet read, or, once all were read, the recent ones. */
  count: number;
  /** Who is in the story: agents that replied and whoever mentioned the person, in the order they spoke. */
  people: string[];
  /** The last steps of the story, the oldest first: who, and what they wrote, cut to a snippet. */
  story: Array<{ name: string; text: string }>;
  lastAt: Date;
};

export type WaitingOnYou = {
  approvals: ApprovalWaiting[];
  agentsWaiting: AgentWaiting[];
  failures: FailedRuns[];
  mentions: MentionWaiting[];
  updates: RoomUpdates[];
  /** What the badge counts: approvals, agents waiting, failures and direct mentions. Updates are not counted. */
  needsYou: number;
  /** Replies and mentions the person has not read yet. */
  updatesSinceYouLeft: number;
};

// What was already seen still shows for this long, below what was not.
const SEEN_FOR_MS = 7 * 24 * 60 * 60 * 1000;
const EVENT_LIMIT = 200;
const MENTION_LIMIT = 100;
const STORY_STEPS = 3;
const SNIPPET = 160;

const snippetOf = (text: string) => (text.length <= SNIPPET ? text : `${text.slice(0, SNIPPET).trimEnd()}…`);

/**
 * ADR-0126: "Waiting on you": what needs the person, read from what the product already keeps (ADR-0070: no
 * Attention Broker). What needs them: approvals they may decide (`canDecideApproval`), the soonest to expire first; the
 * runs they asked for that wait on them; and the runs they asked for that failed, one item per Room and agent. Then the
 * updates: replies to them and mentions of them, one item per Room with a one-line story. Only Rooms they are an
 * active member of, in their workspace. It resolves itself: an approval decided or expired leaves, a failure tried
 * again, dismissed or followed by a reply of the agent leaves, and updates count as read once the person reads the Room
 * past them (`markRoomRead`).
 */
export async function listWaitingOnYou(
  deps: Pick<Deps, "db" | "clock">,
  auth: AuthContext,
  // How many replies, mentions and failures, and how many pending mentions, are read at most; a test lowers them.
  { eventLimit = EVENT_LIMIT, mentionLimit = MENTION_LIMIT }: { eventLimit?: number; mentionLimit?: number } = {},
): Promise<WaitingOnYou> {
  const rooms = await listActiveRoomsOfCaller(deps.db, auth);
  const byId = new Map(rooms.map((each) => [each.id, each]));
  const placeOf = (roomId: string): Place => {
    const found = byId.get(roomId);
    return { roomId, roomName: found && !found.personal ? found.name : null };
  };
  const since = new Date(deps.clock.now().getTime() - SEEN_FOR_MS);
  const [pending, events, pendingMentions] = await Promise.all([
    listPendingApprovalsIn(
      deps.db,
      auth,
      rooms.map((each) => each.id),
    ),
    listAttentionEventsOfCaller(deps.db, auth, {
      rooms,
      since,
      limit: eventLimit,
    }),
    // #1156: apart from the rest, so that newer things elsewhere do not push a pending mention out of the limit.
    listPendingMentionsOfCaller(deps.db, auth, { rooms, limit: mentionLimit }),
  ]);
  const toolIds = [...new Set(pending.map((each) => each.toolId))];
  const agentIds = [
    ...pending.map((each) => each.agentId),
    ...events.flatMap((event) =>
      event.kind === "run_end" ? [event.agentId] : event.author.type === "agent" ? [event.author.id] : [],
    ),
    ...pendingMentions.mentions.flatMap((each) => (each.author.type === "agent" ? [each.author.id] : [])),
  ];
  const personIds = [
    ...pending.map((each) => each.requestedBy),
    ...events.flatMap((event) => (event.kind === "mention" && event.author.type === "user" ? [event.author.id] : [])),
    ...pendingMentions.mentions.flatMap((each) => (each.author.type === "user" ? [each.author.id] : [])),
  ];
  const [agents, people, toolNames, modes] = await Promise.all([
    findAgentSummaries(deps.db, auth, [...new Set(agentIds)]),
    findPeopleNamesEverInWorkspace(deps.db, auth, [...new Set(personIds)]),
    findActiveToolNames(deps.db, auth, toolIds),
    Promise.all(toolIds.map(async (toolId) => [toolId, await findToolAccountMode(deps.db, auth, toolId)] as const)),
  ]);
  const personal = new Map(modes);
  const agentOf = (id: string): Named => ({ id, name: agents.get(id)?.name ?? "An agent" });
  const personOf = (id: string): Named => ({ id, name: people.get(id) ?? "Someone" });

  const approvals: ApprovalWaiting[] = [];
  const agentsWaiting: AgentWaiting[] = [];
  for (const each of pending) {
    const room = byId.get(each.roomId);
    if (!room) continue;
    const common = {
      ...placeOf(each.roomId),
      approvalId: each.id,
      agent: agentOf(each.agentId),
      toolName: toolNames.get(each.toolId) ?? null,
      operation: each.operation,
      createdAt: each.createdAt,
      expiresAt: each.expiresAt,
    };
    if (each.requestedBy === auth.userId) {
      agentsWaiting.push({ ...common, kind: each.kind });
      continue;
    }
    // #625, #626: a write with someone's own account, and a request for their account, are theirs alone.
    const write = {
      accountOwner: personal.get(each.toolId) === "personal" ? each.requestedBy : null,
      kind: each.kind,
    };
    const facts = { membership: { role: room.role, status: "active" as const } };
    if (canDecideApproval({ type: "user", userId: auth.userId }, facts, write)) {
      approvals.push({ ...common, requestedBy: personOf(each.requestedBy) });
    }
  }

  // Failures, newest first per Room and agent. One is resolved when its run was tried again or dismissed, and so is
  // every older one of that agent there; and so when the agent replied to the person after it.
  const failureEvents = events.flatMap((event) =>
    event.kind === "run_end" && event.status !== "replied" ? [{ ...event, runId: event.runId }] : [],
  );
  const dismissed = await findDismissedRunIds(
    deps.db,
    auth,
    failureEvents.map((each) => each.runId),
  );
  const keyOf = (roomId: string, agentId: string) => `${roomId}:${agentId}`;
  const resolvedUpTo = new Map<string, number>();
  const resolve = (key: string, seq: number) => resolvedUpTo.set(key, Math.max(resolvedUpTo.get(key) ?? 0, seq));
  for (const event of events) {
    if (event.kind === "run_end" && event.status === "replied") resolve(keyOf(event.roomId, event.agentId), event.seq);
  }
  for (const each of failureEvents) {
    if (dismissed.has(each.runId)) resolve(keyOf(each.roomId, each.agentId), each.seq);
  }
  const failures = new Map<string, FailedRuns>();
  for (const each of failureEvents) {
    const key = keyOf(each.roomId, each.agentId);
    if (each.seq <= (resolvedUpTo.get(key) ?? 0)) continue;
    const found = failures.get(key);
    if (found) found.count += 1;
    else {
      failures.set(key, {
        ...placeOf(each.roomId),
        agent: agentOf(each.agentId),
        status: each.status,
        runId: each.runId,
        count: 1,
        lastAt: each.createdAt,
      });
    }
  }

  // #1156: a direct mention not read yet needs the person, until they read past it or write in the Room after it.
  // Only people are mentioned one by one: every mention is direct. It goes here instead of Updates.
  const mentions: MentionWaiting[] = pendingMentions.mentions.map((each) => ({
    ...placeOf(each.roomId),
    seq: each.seq,
    mentionedBy: {
      type: each.author.type,
      ...(each.author.type === "agent" ? agentOf(each.author.id) : personOf(each.author.id)),
    },
    createdAt: each.createdAt,
  }));

  // Updates, per Room: the replies not read yet, or, in a Room read already, the recent replies and mentions.
  const byRoom = new Map<string, typeof events>();
  for (const event of events) {
    if (event.kind === "run_end" && event.status !== "replied") continue;
    if (event.kind === "mention" && event.unread) continue;
    byRoom.set(event.roomId, [...(byRoom.get(event.roomId) ?? []), event]);
  }
  const updates: RoomUpdates[] = [];
  for (const [roomId, newestFirst] of byRoom) {
    const unread = newestFirst.filter((event) => event.unread);
    const told = (unread.length > 0 ? unread : newestFirst).toReversed();
    const steps = told.map((event) => {
      if (event.kind === "mention") {
        const author = event.author.type === "agent" ? agentOf(event.author.id) : personOf(event.author.id);
        return { name: author.name, text: snippetOf(event.text) };
      }
      return { name: agentOf(event.agentId).name, text: event.text === null ? "" : snippetOf(event.text) };
    });
    updates.push({
      ...placeOf(roomId),
      lastSeq: byId.get(roomId)?.lastSeq ?? 0,
      firstUnreadSeq: unread.at(-1)?.seq ?? null,
      unread: unread.length,
      count: told.length,
      people: [...new Set(steps.map((step) => step.name))],
      story: steps.slice(-STORY_STEPS),
      // The events come the most recent first.
      lastAt: newestFirst[0]?.createdAt ?? deps.clock.now(),
    });
  }

  const failed = [...failures.values()];
  return {
    approvals,
    agentsWaiting,
    failures: failed,
    mentions,
    updates,
    // The list of mentions stops at its limit; the badge counts them all.
    needsYou: approvals.length + agentsWaiting.length + failed.length + pendingMentions.total,
    updatesSinceYouLeft: updates.reduce((sum, each) => sum + each.unread, 0),
  };
}
