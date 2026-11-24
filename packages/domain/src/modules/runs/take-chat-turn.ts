import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { findAgentDescriptions, findAgentSummaries } from "../agents/index.ts";
import { judgeWithCredits, recordModelUsage } from "../billing/index.ts";
import { findActiveRole, findPeopleNames } from "../identity/index.ts";
import { decideTurn } from "../participation/index.ts";
import {
  findEventBySeq,
  findRoomTurnFacts,
  listActiveRoomMembers,
  listMessagesUpTo,
  listRoomAgentIds,
  toConversationLines,
} from "../rooms/index.ts";
import { queueRuns } from "./queue-runs.ts";
import { hasRunForTrigger } from "./runs.repo.ts";

type ChatTurnDeps = Pick<
  Deps,
  "db" | "redis" | "clock" | "logger" | "runLauncher" | "turnJudge" | "agentRequestCaps" | "billing"
>;

/** Messages read per page while looking back over the hour a request to be quiet lasts. */
const PAGE = 200;
/** How far back the turn reads: the hour a request to be quiet lasts in the chat (ADR-0117). */
const QUIET_HOUR_MS = 60 * 60_000;
/** The judge answers within this or the message stays between the people: a reply much later reads as out of place. */
const JUDGE_TIMEOUT_MS = 5_000;

type ChatTurnOutcome =
  | { status: "skipped"; reason: "not_a_room" | "not_a_person" | "mentions_an_agent" | "no_agents" | "already_taken" }
  | { status: "decided"; runs: number };

/**
 * #1328: the turn of a Room's agents after a person's message that @mentions none (founder's decision, 2026-11-24: a
 * natural conversation, ADR-0117). The message's own mentions are answered by the path of #18, at no delay; this
 * runs after, on the Run Worker, and decides with `decideTurn` whether an agent answers: one asked without its name,
 * a follow-up to it, a question to the group, a subject of its speciality. The chosen agent's run is queued with the
 * message as its trigger and its author as the requester, as a mention's would be. Taken twice (a retried step), the
 * second finds the run of the first and decides nothing.
 */
export async function takeChatTurn(
  deps: ChatTurnDeps,
  input: {
    workspaceId: string;
    roomId: string;
    seq: number;
    /** #1338: the Temporal attempt of the step, the key of the judge's usage event; a fresh id without one. */
    attempt?: string | undefined;
  },
): Promise<ChatTurnOutcome> {
  const startedAt = deps.clock.now().getTime();
  const scope: WorkspaceScope = { workspaceId: input.workspaceId };
  const facts = await findRoomTurnFacts(deps.db, scope, input.roomId);
  if (facts === undefined || facts.kind !== "room" || facts.archived)
    return { status: "skipped", reason: "not_a_room" };
  const event = await findEventBySeq(deps.db, scope, input.roomId, input.seq);
  if (event?.type !== "message.posted" || event.author.type !== "user") {
    return { status: "skipped", reason: "not_a_person" };
  }
  if ((event.payload.mentions ?? []).some((mention) => mention.type === "agent")) {
    return { status: "skipped", reason: "mentions_an_agent" };
  }
  const userId = event.author.id;
  const role = await findActiveRole(deps.db, { ...scope, userId, role: "member" }, userId);
  if (role === null) return { status: "skipped", reason: "not_a_person" };
  const auth: AuthContext = { workspaceId: input.workspaceId, userId, role };

  const inRoom = await listRoomAgentIds(deps.db, auth, input.roomId);
  const summaries = await findAgentSummaries(deps.db, auth, inRoom);
  // In the order they were brought; an agent archived in the catalog stays in the Room but answers no one (#16).
  const agentIds = inRoom.filter((id) => summaries.get(id)?.archived === false);
  if (agentIds.length === 0) return { status: "skipped", reason: "no_agents" };
  if (await hasRunForTrigger(deps.db, auth, input.roomId, input.seq)) {
    return { status: "skipped", reason: "already_taken" };
  }
  const descriptions = await findAgentDescriptions(deps.db, auth, agentIds);
  const memberIds = (await listActiveRoomMembers(deps.db, auth, input.roomId)).map((member) => member.userId);
  const names = await findPeopleNames(deps.db, auth, memberIds);
  const messages = await messagesOfTheHour(deps, auth, input.roomId, input.seq);
  const lines = await toConversationLines(deps, auth, input.roomId, messages.reverse());
  const line = lines.find((one) => one.seq === input.seq);
  if (line === undefined) return { status: "skipped", reason: "not_a_person" };

  // #1338: out of credits, the judge pauses: the message stays between the people until credits come in.
  const judge = await judgeWithCredits(deps, scope, deps.turnJudge);
  const decision = await decideTurn(
    judge,
    {
      workspaceId: input.workspaceId,
      roomId: input.roomId,
      channel: "text",
      now: line.at,
      agents: agentIds.map((id) => ({
        id,
        name: summaries.get(id)?.name ?? "",
        description: descriptions.get(id) ?? "",
      })),
      people: memberIds.flatMap((id) => names.get(id) ?? []),
      mentions: [],
      trigger: { kind: "line", line },
      recent: lines.filter((one) => one.seq < input.seq),
      // The chat keeps no state of its own: a request to be quiet is read from the recent lines.
      states: {},
      mode: facts.turnTaking,
    },
    { signal: AbortSignal.timeout(JUDGE_TIMEOUT_MS) },
  );
  if (!decision.ok) {
    deps.logger.warn("chat turn refused", { roomId: toPublicId("room", input.roomId), code: decision.error.code });
    return { status: "decided", runs: 0 };
  }
  const { usage, model } = decision.value;
  if (usage !== undefined && model !== undefined) {
    await recordModelUsage(deps, scope, {
      source: "turn_judge",
      subject: toPublicId("room", input.roomId),
      attempt: input.attempt ?? uuidv7(deps.clock.now()),
      call: 1,
      model,
      usage,
      roomId: input.roomId,
      requestedBy: userId,
    });
  }
  const decideMs = deps.clock.now().getTime() - startedAt;
  for (const one of decision.value.agents) {
    // #1328: the reason of every decision, counted per channel from these lines; never what was said nor a name.
    deps.logger.info("turn decided", {
      channel: "text",
      roomId: toPublicId("room", input.roomId),
      agentId: toPublicId("agent", one.agentId),
      action: one.action,
      reason: one.reason,
      via: decision.value.via,
      peopleInRoom: memberIds.length,
      decideMs,
    });
  }
  const speaking = decision.value.agents.filter((one) => one.action !== "silent");
  if (speaking.length === 0) return { status: "decided", runs: 0 };
  // Decided outside the Room's lock while the judge answered: queueing checks again, under it, that each agent is still
  // in the Room and under the cap of requests a mention has (#383), and, for an entry nobody called for, that the Room
  // is still natural. One called by name is answered in "only when called" too.
  const queued = [];
  for (const uncalled of [false, true]) {
    const agentIds = speaking.filter((one) => (one.reason !== "addressed") === uncalled).map((one) => one.agentId);
    if (agentIds.length === 0) continue;
    const chatTurn = { maxQueued: deps.agentRequestCaps.agentMaxQueuedRuns, uncalled };
    queued.push(...(await queueRuns(deps, auth, { roomId: input.roomId, triggerSeq: input.seq, agentIds, chatTurn })));
  }
  for (const run of queued) {
    if (run.status !== "queued") continue;
    try {
      await deps.runLauncher.launch({
        runId: run.runId,
        roomId: input.roomId,
        agentId: run.agentId,
        workspaceId: input.workspaceId,
        requestedBy: userId,
        role,
      });
    } catch (error) {
      // The worker's sweep launches a run left queued (ADR-0034).
      deps.logger.warn("chat turn launch failed", { runId: toPublicId("run", run.runId), ...errorFields(error) });
    }
  }
  return { status: "decided", runs: queued.length };
}

/**
 * #1328: the messages up to `seq`, the newest first, back to an hour before it (and the first one older, so the turn
 * still sees what came just before): the chat keeps no state, so a request to be quiet is read from them, however busy
 * the Room was. The judge reads only the last ones.
 */
async function messagesOfTheHour(deps: Pick<Deps, "db">, auth: AuthContext, roomId: string, seq: number) {
  const all: Awaited<ReturnType<typeof listMessagesUpTo>> = [];
  let upTo = seq;
  for (;;) {
    const page = await listMessagesUpTo(deps.db, auth, { roomId, upTo, after: 0, limit: PAGE });
    all.push(...page);
    const oldest = page.at(-1);
    const newest = all[0];
    if (page.length < PAGE || oldest === undefined || newest === undefined) return all;
    if (newest.createdAt.getTime() - oldest.createdAt.getTime() > QUIET_HOUR_MS) return all;
    upTo = oldest.seq - 1;
  }
}
