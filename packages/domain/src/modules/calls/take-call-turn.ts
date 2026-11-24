import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { findAgentDescriptions, findAgentSummaries } from "../agents/index.ts";
import { judgeWithCredits, recordModelUsage } from "../billing/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { decideTurn } from "../participation/index.ts";
import {
  type ConversationLine,
  findLastSeq,
  findRoomTurnFacts,
  listCallUtterances,
  listMessagesUpTo,
  toConversationLines,
} from "../rooms/index.ts";
import { queueRuns } from "../runs/index.ts";
import { starterOf } from "./call-view.ts";
import { type CallAgentRecord, findCall, listCallAgents, setCallAgentGate } from "./calls.repo.ts";

type TurnDeps = Pick<
  Deps,
  "db" | "redis" | "clock" | "logger" | "runLauncher" | "messageAttachments" | "calls" | "turnJudge" | "billing"
>;

/**
 * What the call's workflow does after a line: speak the reply of this run, or wait for the next line. While a question
 * waits for a person to answer it, `waitMs` says when to tick so the gate sees it went unanswered.
 */
export type CallTurn =
  | { kind: "speak"; callAgentId: string; runId: string }
  | { kind: "listen"; questionPending: boolean; waitMs?: number };

/** How many lines of the conversation the gate reads; the Room's memory holds what is older. */
const RECENT_LINES = 20;
/** #1307: a question to the group waits this long for a person to answer it (CALL_QUESTION_WAIT_MS overrides). */
const QUESTION_WAIT_MS = 2_000;
/** The tick comes a little after the question is due, so the gate sees it due. */
const TICK_MARGIN_MS = 250;
/** The judge answers within this or the line stays between the people: past it, the moment has passed. */
const JUDGE_TIMEOUT_MS = 3_000;

/**
 * #1043, #1307, #1328: the turn of the call for one line (or a tick of time, for a question nobody answered), as a
 * natural conversation, by the chat's own decider (`decideTurn`, channel "voice", ADR-0117): its rules decide the plain
 * cases at no latency, and a line they leave open goes once to the turn's judge, which names the agent to answer or
 * none. Then the floor: one agent speaks at a time. Called by name wins; otherwise the one already talking with the
 * people, or the first the decider chose. The others stay silent. The winner's run is queued with
 * the line as its trigger and the person who started the call as its requester. `mayStart` false (a line older than
 * the newest one the workflow holds) still moves every agent's state, but starts no run: that moment has passed.
 */
export async function takeCallTurn(
  deps: TurnDeps,
  input: {
    workspaceId: string;
    callId: string;
    seq: number | null;
    mayStart: boolean;
    people?: string[];
    /** #1338: the Temporal attempt of the step, the key of the judge's usage event; a fresh id without one. */
    attempt?: string;
  },
): Promise<CallTurn> {
  const scope: WorkspaceScope = { workspaceId: input.workspaceId };
  const listen: CallTurn = { kind: "listen", questionPending: false };
  const services = deps.calls;
  const found = await findCall(deps.db, scope, input.callId);
  if (services === undefined || !found || found.state !== "active") return listen;
  const auth = await starterOf(deps.db, scope, found);
  if (auth === null) return listen;
  // #1217: an agent is in a call inside a Room when the media server saw it enter (the voice bridge brought it).
  const agents = (await listCallAgents(deps.db, scope, found.id)).filter((one) => one.state === "in_call");
  if (agents.length === 0) return listen;
  const questionWaitMs = services.questionWaitMs ?? QUESTION_WAIT_MS;
  const startedAt = deps.clock.now().getTime();

  // A tick reads up to the question no one answered, so the messages written after it cannot push it out of the window.
  const asked = agents.flatMap((one) => (one.gate.pendingQuestion === null ? [] : [one.gate.pendingQuestion.seq]));
  const upTo = input.seq ?? (asked.length > 0 ? Math.min(...asked) : await findLastSeq(deps.db, auth, found.roomId));
  const messages = await listMessagesUpTo(deps.db, auth, { roomId: found.roomId, upTo, after: 0, limit: RECENT_LINES });
  const lines = await toConversationLines(deps, auth, found.roomId, messages.reverse());
  const triggerLine = input.seq === null ? undefined : lines.find((line) => line.seq === input.seq);
  if (input.seq !== null && (triggerLine === undefined || triggerLine.speaker.kind !== "person")) {
    return listenAfter(agents, startedAt, questionWaitMs);
  }
  const recent = lines.filter((line) => input.seq === null || line.seq < input.seq);

  const now = deps.clock.now().getTime();
  const callLines = lines.filter((line) => line.at >= found.createdAt.getTime());
  // #1307: only the people in the call count, and only they may be addressed: someone of the Room outside it is not.
  const people = await peopleInCall(deps, auth, found, input.people);
  const names = await findAgentSummaries(
    deps.db,
    auth,
    agents.map((one) => one.agentId),
  );
  const nameOf = (agent: CallAgentRecord) => names.get(agent.agentId)?.name ?? "";

  const descriptions = await findAgentDescriptions(
    deps.db,
    auth,
    agents.map((one) => one.agentId),
  );
  const states = Object.fromEntries(agents.map((one) => [one.agentId, one.gate]));
  const facts = await findRoomTurnFacts(deps.db, scope, found.roomId);
  // #1338: out of credits, the judge pauses: an open line stays between the people until credits come in.
  const judge = await judgeWithCredits(deps, scope, deps.turnJudge);
  const decision = await decideTurn(
    judge,
    {
      workspaceId: scope.workspaceId,
      roomId: found.roomId,
      channel: "voice",
      now,
      agents: agents.map((one) => ({
        id: one.agentId,
        name: nameOf(one),
        description: descriptions.get(one.agentId) ?? "",
      })),
      people,
      mentions: [],
      trigger: triggerLine === undefined ? { kind: "tick" } : { kind: "line", line: triggerLine },
      recent,
      states,
      mode: callMode(facts?.turnTaking ?? "natural", services.proactivity ?? "speak"),
      questionWaitMs,
    },
    // The judge answers within this or the line stays between the people: past it, the moment has passed.
    { signal: AbortSignal.timeout(JUDGE_TIMEOUT_MS) },
  );
  if (!decision.ok) {
    deps.logger.warn("call turn refused", { callId: toPublicId("call", found.id), code: decision.error.code });
    return listen;
  }
  const { usage, model } = decision.value;
  if (usage !== undefined && model !== undefined) {
    await recordModelUsage(deps, scope, {
      source: "turn_judge",
      subject: toPublicId("call", found.id),
      attempt: input.attempt ?? uuidv7(deps.clock.now()),
      call: 1,
      model,
      usage,
      roomId: found.roomId,
      requestedBy: auth.userId,
    });
  }

  // One agent speaks at a time in a call: called by name first, then the one already talking, then the first brought.
  const talking = lastAgentToSpeak(callLines);
  const speaking = decision.value.agents.filter((one) => one.action === "speak");
  const winner =
    speaking.find((one) => one.reason === "addressed") ??
    speaking.find((one) => one.agentId === talking) ??
    speaking[0];
  let turn: CallTurn | null = null;
  for (const one of decision.value.agents) {
    const agent = agents.find((candidate) => candidate.agentId === one.agentId);
    if (agent === undefined) continue;
    let action = one.action;
    let reason: string = one.reason;
    let next = one.state;
    if (action === "speak" && (one !== winner || !input.mayStart)) {
      action = "silent";
      reason = one === winner ? "moment_passed" : "floor_taken";
      next = { ...one.state, lastSpokeAt: agent.gate.lastSpokeAt };
    }
    await setCallAgentGate(deps.db, scope, agent.id, next);
    // #1307, #1328: the reason of every decision, counted per channel and call from these lines; never what was said
    // nor a name.
    deps.logger.info("turn decided", {
      channel: "voice",
      callId: toPublicId("call", found.id),
      agentId: toPublicId("agent", one.agentId),
      action,
      reason,
      via: decision.value.via,
      peopleInCall: people.length,
      decideMs: deps.clock.now().getTime() - startedAt,
    });
    if (one === winner && action === "speak") {
      const triggerSeq = input.seq ?? agent.gate.pendingQuestion?.seq ?? null;
      if (triggerSeq === null) continue;
      const runId = await startRun(deps, auth, found.roomId, triggerSeq, one.agentId);
      if (runId !== null) turn = { kind: "speak", callAgentId: agent.id, runId };
    }
  }
  if (turn !== null) return turn;
  // Only an agent in the call gets the tick of an unanswered question; one that left would wake the call forever.
  return listenAfter(await listCallAgents(deps.db, scope, found.id), deps.clock.now().getTime(), questionWaitMs);
}

/**
 * The names of the people in the call: those the media server had in it with the line (the API reads it, #1307);
 * else, as when it did not answer or a tick carries no line, those who spoke in the call so far.
 */
async function peopleInCall(deps: TurnDeps, auth: AuthContext, call: { id: string; roomId: string }, ids?: string[]) {
  // An empty room while a person speaks is a media server not caught up yet: who spoke is surer then.
  if (ids !== undefined && ids.length > 0) {
    const names = await findPeopleNamesEverInWorkspace(deps.db, auth, ids);
    return [...new Set(ids)].map((id) => names.get(id) ?? "Someone");
  }
  const said = await listCallUtterances(deps.db, auth, call.roomId, call.id);
  return [...new Set(said.map((event) => event.payload.speaker.name))];
}

/** Listening, and, while a question waits for a person, when it falls due. */
function listenAfter(agents: CallAgentRecord[], now: number, questionWaitMs: number): CallTurn {
  const due = agents.flatMap((one) =>
    one.state === "in_call" && one.gate.pendingQuestion !== null
      ? [one.gate.pendingQuestion.askedAt + questionWaitMs]
      : [],
  );
  if (due.length === 0) return { kind: "listen", questionPending: false };
  return { kind: "listen", questionPending: true, waitMs: Math.max(0, Math.min(...due) - now) + TICK_MARGIN_MS };
}

/** The agent that spoke last in the call: the people are already talking with it. */
function lastAgentToSpeak(callLines: ConversationLine[]): string | undefined {
  return callLines.findLast((line) => line.speaker.kind === "agent")?.speaker.id;
}

/**
 * The call's mode for the turn: the Room's switch "called_only" wins; else the meeting setting (ADR-0117) caps an
 * uncalled entry at a raised hand, or keeps the agents to being called.
 */
function callMode(
  turnTaking: "natural" | "called_only",
  proactivity: "speak" | "raise_hand" | "off",
): "natural" | "raise_hand" | "called_only" {
  if (turnTaking === "called_only" || proactivity === "off") return "called_only";
  return proactivity === "raise_hand" ? "raise_hand" : "natural";
}

async function startRun(deps: TurnDeps, auth: AuthContext, roomId: string, triggerSeq: number, agentId: string) {
  const [queued] = await queueRuns(deps, auth, { roomId, triggerSeq, agentIds: [agentId] });
  if (!queued) return null;
  if (queued.status === "queued") {
    try {
      await deps.runLauncher.launch({
        runId: queued.runId,
        roomId,
        agentId,
        workspaceId: auth.workspaceId,
        requestedBy: auth.userId,
        role: auth.role,
      });
    } catch (error) {
      // The worker's sweep launches a run left queued (ADR-0034); the call still waits for its reply.
      deps.logger.warn("call run launch failed", { runId: toPublicId("run", queued.runId), ...errorFields(error) });
    }
  }
  return queued.runId;
}
