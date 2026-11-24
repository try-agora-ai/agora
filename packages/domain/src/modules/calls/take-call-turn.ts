import { fromPublicId, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import type { CallTurnJudge } from "../../ports/call-turn-judge.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { applyGateEffects, type CallTurnDecision, decideCallTurn } from "../participation/index.ts";
import { findLastSeq, listCallUtterances, listMessagesUpTo, type RoomMessage } from "../rooms/index.ts";
import { queueRuns } from "../runs/index.ts";
import { callRoomName } from "./call-room.ts";
import { starterOf } from "./call-view.ts";
import { type CallAgentRecord, findCall, listCallAgents, setCallAgentGate } from "./calls.repo.ts";

type TurnDeps = Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher" | "messageAttachments" | "calls">;

/**
 * What the call's workflow does after a line: speak the reply of this run, or wait for the next line. While a question
 * waits for a person to answer it, `waitMs` says when to tick so the gate sees it went unanswered.
 */
export type CallTurn =
  | { kind: "speak"; callAgentId: string; runId: string }
  | { kind: "listen"; questionPending: boolean; waitMs?: number };

/** How many lines of the conversation the gate reads; the Room's memory holds what is older. */
const RECENT_LINES = 20;
/** How many of the last lines the judge reads. */
const JUDGE_LINES = 8;
/** #1307: a question to the group waits this long for a person to answer it (CALL_QUESTION_WAIT_MS overrides). */
const QUESTION_WAIT_MS = 2_000;
/** The tick comes a little after the question is due, so the gate sees it due. */
const TICK_MARGIN_MS = 250;
/** The judge answers within this or the line stays between the people: past it, the moment has passed. */
const JUDGE_TIMEOUT_MS = 3_000;

type Verdict = { action: "silent" | "raise_hand" | "speak"; reason: string; via: "rules" | "judge" };
type Decided = { agent: CallAgentRecord; decision: CallTurnDecision; verdict: Verdict; questionSeq: number | null };

/**
 * #1043, #1307: the turn of the call for one line (or a tick of time, for a question nobody answered), as a natural
 * conversation (founder's decision, 2026-11-23). The rules of `decideCallTurn` decide each agent at no latency; a line
 * they leave open (two or more people, no agent named) goes once to the call's judge, which names the agent to answer
 * or none. Then the floor: one agent speaks at a time. Called by name wins; otherwise the one the judge named, or the
 * one already talking with the people, or the first brought. The others stay silent. The winner's run is queued with
 * the line as its trigger and the person who started the call as its requester. `mayStart` false (a line older than
 * the newest one the workflow holds) still moves every agent's state, but starts no run: that moment has passed.
 */
export async function takeCallTurn(
  deps: TurnDeps,
  input: { workspaceId: string; callId: string; seq: number | null; mayStart: boolean },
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

  const upTo = input.seq ?? (await findLastSeq(deps.db, auth, found.roomId));
  const messages = await listMessagesUpTo(deps.db, auth, { roomId: found.roomId, upTo, after: 0, limit: RECENT_LINES });
  const lines = await toLines(deps, auth, found.roomId, messages.reverse());
  const triggerLine = input.seq === null ? undefined : lines.find((line) => line.seq === input.seq);
  if (input.seq !== null && (triggerLine === undefined || triggerLine.speaker.kind !== "person")) {
    return listenAfter(agents, startedAt, questionWaitMs);
  }
  const recent = lines.filter((line) => input.seq === null || line.seq < input.seq);

  const now = deps.clock.now().getTime();
  const callLines = lines.filter((line) => line.at >= found.createdAt.getTime());
  // #1307: only the people in the call count, and only they may be addressed: someone of the Room outside it is not.
  const people = await peopleInCall(deps, auth, found);
  const names = await findAgentSummaries(
    deps.db,
    auth,
    agents.map((one) => one.agentId),
  );
  const nameOf = (agent: CallAgentRecord) => names.get(agent.agentId)?.name ?? "";

  const decided: Decided[] = [];
  for (const agent of agents) {
    const others = agents.filter((one) => one !== agent).map(nameOf);
    const decision = decideCallTurn({
      workspaceId: scope.workspaceId,
      roomId: found.roomId,
      now,
      agent: { id: agent.agentId, name: nameOf(agent) },
      trigger: triggerLine === undefined ? { kind: "tick" } : { kind: "line", line: triggerLine },
      recent,
      participants: [...people, ...others],
      peopleInCall: people.length,
      state: agent.gate,
      proactivity: services.proactivity ?? "speak",
      questionWaitMs,
    });
    if (!decision.ok) {
      deps.logger.warn("call turn refused", { callId: toPublicId("call", found.id), code: decision.error.code });
      continue;
    }
    const { action, reason } = decision.value;
    const verdict: Verdict = { action: action === "ask_judge" ? "silent" : action, reason, via: "rules" };
    decided.push({ agent, decision: decision.value, verdict, questionSeq: agent.gate.pendingQuestion?.seq ?? null });
  }

  // A line the rules left open is the same for every agent: the judge reads it once, and only while it may be answered.
  const open = decided.filter((one) => one.decision.action === "ask_judge");
  if (open.length > 0 && input.mayStart && services.judge !== undefined) {
    const chosen = await judgeLine(deps, services.judge, {
      agents: agents.map(nameOf),
      lines: triggerLine === undefined ? recent : [...recent, triggerLine],
    });
    const capped = services.proactivity === "raise_hand";
    for (const one of open) {
      if (chosen === "failed") one.verdict = { action: "silent", reason: "judge_failed", via: "judge" };
      else if (chosen === null) one.verdict = { action: "silent", reason: "between_people", via: "judge" };
      else if (nameOf(one.agent) !== chosen) one.verdict = { action: "silent", reason: "floor_taken", via: "judge" };
      else {
        // The meeting setting "raise_hand" caps an uncalled entry at a raised hand (ADR-0117).
        const reason = one.decision.reason === "unanswered_question" ? "unanswered_question" : "to_the_agents";
        one.verdict = { action: capped ? "raise_hand" : "speak", reason, via: "judge" };
        if (capped) one.decision = { ...one.decision, effects: { ...one.decision.effects, handRaised: true } };
      }
    }
  }

  const winner = pickSpeaker(decided, lastAgentToSpeak(callLines));
  let turn: CallTurn | null = null;
  for (const one of decided) {
    const verdict = one.verdict;
    if (verdict.action === "speak" && (one !== winner || !input.mayStart)) {
      verdict.action = "silent";
      verdict.reason = one === winner ? "moment_passed" : "floor_taken";
    }
    const next = applyGateEffects(one.agent.gate, { action: verdict.action, effects: one.decision.effects }, now);
    await setCallAgentGate(deps.db, scope, one.agent.id, next);
    // #1307: the reason of every decision, counted per call from these lines; never what was said nor a name.
    deps.logger.info("call turn decided", {
      callId: toPublicId("call", found.id),
      agentId: toPublicId("agent", one.agent.agentId),
      action: verdict.action,
      reason: verdict.reason,
      via: verdict.via,
      peopleInCall: people.length,
      decideMs: deps.clock.now().getTime() - startedAt,
    });
    if (one === winner && verdict.action === "speak") {
      const triggerSeq = input.seq ?? one.questionSeq;
      if (triggerSeq === null) continue;
      const runId = await startRun(deps, auth, found.roomId, triggerSeq, one.agent.agentId);
      if (runId !== null) turn = { kind: "speak", callAgentId: one.agent.id, runId };
    }
  }
  if (turn !== null) return turn;
  // Only an agent in the call gets the tick of an unanswered question; one that left would wake the call forever.
  return listenAfter(await listCallAgents(deps.db, scope, found.id), deps.clock.now().getTime(), questionWaitMs);
}

/**
 * The names of the people in the call: those the media server has in its room, when this service reaches it; else
 * those who spoke in the call so far (a person who has not spoken yet is not counted). Only ids reach the log.
 */
async function peopleInCall(deps: TurnDeps, auth: AuthContext, call: { id: string; roomId: string }) {
  let ids: string[] | null = null;
  const presence = deps.calls?.presence;
  if (presence !== undefined) {
    try {
      const identities = await presence.listParticipants(callRoomName(call.id));
      ids = identities.flatMap((identity) => fromPublicId("user", identity) ?? []);
    } catch (error) {
      deps.logger.warn("call participants not read", { callId: toPublicId("call", call.id), ...errorFields(error) });
    }
  }
  // An empty room while a person speaks is a media server not caught up yet: who spoke is surer then.
  if (ids !== null && ids.length > 0) {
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

/** The judge's choice: an agent's name, none (between people), or a failure, which keeps every agent silent. */
async function judgeLine(
  deps: TurnDeps,
  judge: CallTurnJudge,
  input: { agents: string[]; lines: GateLine[] },
): Promise<string | null | "failed"> {
  try {
    const judged = await judge.judge(
      {
        agents: input.agents,
        lines: input.lines.slice(-JUDGE_LINES).map((line) => ({ speaker: line.speaker.name, text: line.text })),
      },
      { signal: AbortSignal.timeout(JUDGE_TIMEOUT_MS) },
    );
    return judged.agent;
  } catch (error) {
    // Once and closed: a retry would answer later than the conversation. The error carries no content (ADR-0014).
    deps.logger.warn("call judge failed", errorFields(error));
    return "failed";
  }
}

/** The agent that spoke last in the call: the people are already talking with it. */
function lastAgentToSpeak(callLines: GateLine[]): string | undefined {
  return callLines.findLast((line) => line.speaker.kind === "agent")?.speaker.id;
}

/** Called by name first, in the order the agents were brought; then the one already talking; then the first. */
function pickSpeaker(decided: Decided[], talking: string | undefined): Decided | undefined {
  const speaking = decided.filter((one) => one.verdict.action === "speak");
  return (
    speaking.find((one) => one.verdict.reason === "addressed") ??
    speaking.find((one) => one.agent.agentId === talking) ??
    speaking[0]
  );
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

type GateLine = {
  workspaceId: string;
  roomId: string;
  seq: number;
  at: number;
  speaker: { kind: "person" | "agent"; name: string; id?: string };
  text: string;
};

/** The Room's conversation as the gate reads it: a call's line by its speaker, a message by its author's name. */
async function toLines(
  deps: TurnDeps,
  auth: AuthContext,
  roomId: string,
  messages: RoomMessage[],
): Promise<GateLine[]> {
  const ids = (type: "user" | "agent") => [
    ...new Set(messages.flatMap((m) => (m.author.type === type && m.speaker === undefined ? [m.author.id] : []))),
  ];
  const people = await findPeopleNamesEverInWorkspace(deps.db, auth, ids("user"));
  const agents = await findAgentSummaries(deps.db, auth, ids("agent"));
  return messages.map((message) => {
    const base = {
      workspaceId: auth.workspaceId,
      roomId,
      seq: message.seq,
      at: message.createdAt.getTime(),
      text: message.text,
    };
    if (message.speaker !== undefined) return { ...base, speaker: { kind: "person" as const, name: message.speaker } };
    if (message.author.type === "agent") {
      return {
        ...base,
        speaker: {
          kind: "agent" as const,
          name: agents.get(message.author.id)?.name ?? "Agent",
          id: message.author.id,
        },
      };
    }
    const id = message.author.type === "user" ? message.author.id : undefined;
    return { ...base, speaker: { kind: "person" as const, name: (id && people.get(id)) || "Someone" } };
  });
}
