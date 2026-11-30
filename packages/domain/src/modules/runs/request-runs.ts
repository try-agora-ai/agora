import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { errorFields } from "../../platform/logger.ts";
import { ensureMetis, findAgentSummaries } from "../agents/index.ts";
import { holdCreditsForRunIn } from "../billing/index.ts";
import { holdTalkAudience, mayTalkToAgent } from "../library/index.ts";
import { listRoomAgentIds, type Mention, postMessage, type RoomEvent, requireRoomAccess } from "../rooms/index.ts";
import { logRunCreated, type QueuedRun, queueRuns, queueRunsIn } from "./queue-runs.ts";
import { findSteeredAgentIds } from "./run-steer.repo.ts";
import { steerRunsIn } from "./run-steering.ts";
import { countQueuedRuns, findQueuedRunsOfRoom, hasRunInProgress } from "./runs.repo.ts";
import { refuseAgentRequests, selectAgentsToRun } from "./select-agents.ts";

type PostMessageDeps = Pick<
  Deps,
  | "db"
  | "redis"
  | "clock"
  | "logger"
  | "runLauncher"
  | "agentRequestCaps"
  | "messageAttachments"
  | "modelProviders"
  | "billing"
> &
  Partial<Pick<Deps, "chatTurns">>;

/**
 * The agents a message calls, and the launch of each run still queued (#18, items 1 and 2). For a resend of a message
 * already stored (a lost answer), its runs are asked for again, finding the ones already there: one still queued is
 * launched again, as by the worker's sweep when its launch was lost (ADR-0034); one that already started or ended is
 * not, so the agent never runs twice for one message.
 */
async function requestRunsAgain(
  deps: PostMessageDeps,
  auth: AuthContext,
  roomId: string,
  event: RoomEvent,
): Promise<QueuedRun[]> {
  if (event.type !== "message.posted") return [];
  const mentions = event.payload.mentions ?? [];
  // Most messages call no agent: they cost no read.
  if (!mentions.some((mention) => mention.type === "agent")) return [];
  const inRoom = await listRoomAgentIds(deps.db, auth, roomId);
  const agents = await findAgentSummaries(deps.db, auth, inRoom);
  const agentIds = selectAgentsToRun({
    authorType: event.author.type,
    mentions,
    // An agent archived in the catalog stays in the Room but answers no one (#16).
    agentsInRoom: inRoom.filter((agentId) => agents.get(agentId)?.archived === false),
  });
  // ADR-0122: an agent the message steered got it in its working run, and gets no run of its own.
  const steered = new Set(await findSteeredAgentIds(deps.db, auth, roomId, event.seq));
  const unsteered = agentIds.filter((agentId) => !steered.has(agentId));
  if (unsteered.length === 0) return [];
  return queueRuns(deps, auth, { roomId, triggerSeq: event.seq, agentIds: unsteered });
}

/** The agents of `mentions`, each once: every one is in the Room and not archived, or the message was refused. */
const mentionedAgents = (mentions: Mention[]) =>
  selectAgentsToRun({
    authorType: "user",
    mentions,
    agentsInRoom: mentions.flatMap((mention) => (mention.type === "agent" ? [mention.id] : [])),
  });

/**
 * #383 (P1 of epic #4): the caps on the agents a person's message calls, under the Room's lock: at most
 * `messageMaxAgents` agents, and none with `agentMaxQueuedRuns` requests waiting in the Room, counted in the Postgres
 * in the transaction that writes the message's runs, so two messages at once cannot both take an agent's last place.
 */
async function admitAgentRequests(
  deps: PostMessageDeps,
  auth: AuthContext,
  roomId: string,
  tx: Tx,
  mentions: Mention[],
) {
  const agentIds = mentionedAgents(mentions);
  if (agentIds.length === 0) return undefined;
  return refuseAgentRequests({
    agentIds,
    queuedByAgent: await countQueuedRuns(tx, auth, roomId, agentIds),
    maxAgents: deps.agentRequestCaps.messageMaxAgents,
    maxQueued: deps.agentRequestCaps.agentMaxQueuedRuns,
  });
}

/**
 * What the Room Orchestrator does with a person's message (#18, items 1 and 2): `postMessage`, and, in its transaction,
 * a run queued for each agent of the Room it mentions, within the caps (#383); after the commit, each run still queued
 * is launched. A launch that fails leaves the run's row queued, and the worker's sweep (`relaunchQueuedRuns`) launches
 * it again (ADR-0034); the message is stored, so the request still succeeds (orchestrator's decision on #19).
 */
export async function postMessageAndRequestRuns(
  deps: PostMessageDeps,
  auth: AuthContext,
  input: Parameters<typeof postMessage>[2],
  /**
   * ADR-0151: a Routine's scheduled firing posts nothing when the workspace has no credits for a Run, decided under the
   * Room's lock and the balance's, in the message's transaction, so the Run it asks for is the one admitted.
   */
  options: { requireCredits?: boolean } = {},
): Promise<Awaited<ReturnType<typeof postMessage>> | { ok: false; error: { code: "agent_assist_unavailable" } }> {
  const { roomId } = input;
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  // ADR-0169: a conversation opened with a catalog agent is there only while the person talks to that agent.
  const { conversationAgentId } = access.value;
  if (conversationAgentId !== undefined && !(await mayTalkToAgent(deps.db, auth, conversationAgentId)))
    return { ok: false, error: { code: "room_not_found" } };
  const identity =
    access.value.kind === "personal" && (input.mentions ?? []).length === 0
      ? conversationAgentId === undefined
        ? await ensureMetis(deps, auth)
        : { ok: true as const, value: { id: conversationAgentId } }
      : undefined;
  if (identity && !identity.ok) return identity;
  const metis = identity?.ok ? identity.value : undefined;
  let created: QueuedRun[] = [];
  let committedAt: number | undefined;
  // ADR-0151: a message that requires credits decides on them and reserves them at one instant: the decision and the
  // Run's reservation, later in the same transaction, both expire grants by the clock, and must agree.
  const at = options.requireCredits ? deps.clock.now() : undefined;
  const inTx = at === undefined ? deps : { ...deps, clock: { now: () => at } };
  const posted = await postMessage(inTx, auth, input, {
    onCommitted: (at) => {
      committedAt = at;
    },
    // ADR-0169: the audience is decided again under its locks, so a revocation commits before or after the message.
    ...(conversationAgentId !== undefined && {
      before: (tx: Tx) => holdTalkAudience(tx, auth, conversationAgentId),
    }),
    admit: async (tx, mentions) => {
      if (conversationAgentId !== undefined && !(await mayTalkToAgent(tx, auth, conversationAgentId)))
        return { code: "room_not_found" as const };
      if (options.requireCredits) {
        const refusal = await holdCreditsForRunIn(tx, inTx, auth);
        // #1349 (ADR-0152): a held plan says so; too few credits, `out_of_credits`, as a Routine records it.
        if (refusal !== null) return { code: refusal === "plan_held" ? "plan_held" : "out_of_credits" };
      }
      return admitAgentRequests(inTx, auth, roomId, tx, mentions);
    },
    queue: async (tx, event) => {
      if (event.type !== "message.posted") return [];
      const agentIds = mentionedAgents(event.payload.mentions ?? []);
      // ADR-0097: under the Room's lock, a message sent while a run works waits for that run's end.
      const metisIds = metis && !(await hasRunInProgress(tx, auth, roomId)) ? [metis.id] : [];
      // ADR-0122: an agent at work in the Room reads the message at its next step instead of queueing another run.
      const { rest } = metis
        ? { rest: metisIds }
        : await steerRunsIn(tx, inTx, auth, {
            roomId,
            messageSeq: event.seq,
            agentIds,
            facts: access.value,
          });
      const queued = await queueRunsIn(tx, inTx, auth, { roomId, triggerSeq: event.seq, agentIds: rest });
      created = queued;
      // ADR-0151: a Run refused for lack of credits wrote its line too, announced with the rest.
      return queued.flatMap((run) => (run.refused === undefined ? [run.seq] : [run.seq, run.refused.seq]));
    },
  });
  if (!posted.ok) return posted;
  for (const run of created) logRunCreated(deps.logger, roomId, run);
  if (!posted.value.resent && access.value.kind === "room") await askChatTurn(deps, auth, roomId, posted.value.event);
  const runs: Array<Pick<QueuedRun, "runId" | "agentId" | "status">> = posted.value.resent
    ? metis
      ? // ADR-0097: its run, if it has one, was written with it; a waiting message gets none of its own.
        (await findQueuedRunsOfRoom(deps.db, auth, roomId)).map((run) => ({
          runId: run.id,
          agentId: run.agentId,
          status: run.status,
        }))
      : await requestRunsAgain(deps, auth, roomId, posted.value.event)
    : created;
  for (const run of runs) {
    if (run.status !== "queued") continue;
    try {
      await deps.runLauncher.launch({
        runId: run.runId,
        roomId,
        agentId: run.agentId,
        workspaceId: auth.workspaceId,
        requestedBy: auth.userId,
        role: auth.role,
      });
      if (committedAt !== undefined)
        deps.logger.info("run launch responded", {
          runId: toPublicId("run", run.runId),
          committedAt,
          respondedAt: performance.timeOrigin + performance.now(),
        });
    } catch (error) {
      deps.logger.warn("run launch failed", {
        runId: toPublicId("run", run.runId),
        roomId: toPublicId("room", roomId),
        ...errorFields(error),
      });
    }
  }
  return posted;
}

/**
 * #1328: after a person's message in a Room that @mentions no agent, the Run Worker decides whether one of its agents
 * answers (`takeChatTurn`, ADR-0117). Asked after the commit and not waited for: the message is posted, and a mention's
 * run, which needs no decision, was launched above. A turn that could not be asked is logged and lost: the message
 * still stands, and only a mention would have called an agent before.
 */
async function askChatTurn(deps: PostMessageDeps, auth: AuthContext, roomId: string, event: RoomEvent) {
  if (deps.chatTurns === undefined || event.type !== "message.posted" || event.author.type !== "user") return;
  if ((event.payload.mentions ?? []).some((mention) => mention.type === "agent")) return;
  // Most Rooms have no agent: their messages start nothing.
  if ((await listRoomAgentIds(deps.db, auth, roomId)).length === 0) return;
  try {
    await deps.chatTurns.launch({ workspaceId: auth.workspaceId, roomId, seq: event.seq });
  } catch (error) {
    deps.logger.warn("chat turn launch failed", { roomId: toPublicId("room", roomId), ...errorFields(error) });
  }
}
