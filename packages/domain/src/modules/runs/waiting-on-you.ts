import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { findActiveToolNames, findToolAccountMode } from "../library/index.ts";
import { canDecideApproval } from "../policy/index.ts";
import { listActiveRoomsOfCaller, listAttentionEventsOfCaller } from "../rooms/index.ts";
import { listPendingApprovalsIn } from "./approvals.repo.ts";

/** Where an item is: a Room by its name, or the person's own conversation, which has none to show. */
type Place = { roomId: string; roomName: string | null };
type Named = { id: string; name: string };

/** ADR-0119: an approval the person may decide, of a run someone else asked for. */
export type ApprovalWaiting = Place & {
  approvalId: string;
  agent: Named;
  requestedBy: Named;
  toolName: string | null;
  operation: string;
  createdAt: Date;
  expiresAt: Date;
};

/** ADR-0119: a run the person asked for waits on them: a decision only they take, or their own account. */
export type AgentWaiting = Place & {
  approvalId: string;
  agent: Named;
  kind: "write" | "account";
  toolName: string | null;
  operation: string;
  createdAt: Date;
  expiresAt: Date;
};

export type MentionOfYou = Place & {
  seq: number;
  author: Named & { type: "user" | "agent" };
  snippet: string;
  createdAt: Date;
  unread: boolean;
};

export type FinishedRun = Place & {
  seq: number;
  agent: Named;
  status: "replied" | "failed" | "limit_reached";
  snippet: string | null;
  createdAt: Date;
  unread: boolean;
};

export type WaitingOnYou = {
  approvals: ApprovalWaiting[];
  agentsWaiting: AgentWaiting[];
  mentions: MentionOfYou[];
  finishedRuns: FinishedRun[];
  /** What the badge counts: every approval and agent waiting, and the mentions and finished runs not yet seen. */
  unread: number;
};

// What was already seen still shows for this long, below what was not.
const SEEN_FOR_MS = 7 * 24 * 60 * 60 * 1000;
const EVENT_LIMIT = 60;
const SNIPPET = 160;

const snippetOf = (text: string) => (text.length <= SNIPPET ? text : `${text.slice(0, SNIPPET).trimEnd()}…`);

/**
 * ADR-0119: "Waiting on you": what needs the person, read from what the product already keeps (ADR-0070: no
 * Attention Broker). Approvals they may decide (`canDecideApproval`), the soonest to expire first; the runs they asked
 * for that wait on them; mentions of them; and the runs they asked for that ended. Only Rooms they are an active member
 * of, in their workspace. It resolves itself: an approval decided or expired leaves, and a mention or a finished run
 * counts as seen once the person reads the Room past it (`markRoomRead`).
 */
export async function listWaitingOnYou(deps: Pick<Deps, "db" | "clock">, auth: AuthContext): Promise<WaitingOnYou> {
  const rooms = await listActiveRoomsOfCaller(deps.db, auth);
  const byId = new Map(rooms.map((each) => [each.id, each]));
  const placeOf = (roomId: string): Place => {
    const found = byId.get(roomId);
    return { roomId, roomName: found && !found.personal ? found.name : null };
  };
  const [pending, events] = await Promise.all([
    listPendingApprovalsIn(
      deps.db,
      auth,
      rooms.map((each) => each.id),
    ),
    listAttentionEventsOfCaller(deps.db, auth, {
      rooms,
      since: new Date(deps.clock.now().getTime() - SEEN_FOR_MS),
      limit: EVENT_LIMIT,
    }),
  ]);
  const toolIds = [...new Set(pending.map((each) => each.toolId))];
  const agentIds = [
    ...pending.map((each) => each.agentId),
    ...events.flatMap((event) =>
      event.kind === "run_end" ? [event.agentId] : event.author.type === "agent" ? [event.author.id] : [],
    ),
  ];
  const personIds = [
    ...pending.map((each) => each.requestedBy),
    ...events.flatMap((event) => (event.kind === "mention" && event.author.type === "user" ? [event.author.id] : [])),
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

  const mentions: MentionOfYou[] = [];
  const finishedRuns: FinishedRun[] = [];
  for (const event of events) {
    const base = { ...placeOf(event.roomId), seq: event.seq, createdAt: event.createdAt, unread: event.unread };
    if (event.kind === "mention") {
      const author = event.author.type === "agent" ? agentOf(event.author.id) : personOf(event.author.id);
      mentions.push({ ...base, author: { ...author, type: event.author.type }, snippet: snippetOf(event.text) });
    } else {
      finishedRuns.push({
        ...base,
        agent: agentOf(event.agentId),
        status: event.status,
        snippet: event.text === null ? null : snippetOf(event.text),
      });
    }
  }
  const unread =
    approvals.length +
    agentsWaiting.length +
    mentions.filter((each) => each.unread).length +
    finishedRuns.filter((each) => each.unread).length;
  return { approvals, agentsWaiting, mentions, finishedRuns, unread };
}
