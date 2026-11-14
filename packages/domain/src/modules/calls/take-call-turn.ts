import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import type { ProactivityClassifier } from "../../ports/proactivity-classifier.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { listRoomCollections } from "../library/index.ts";
import { listRoomMemory } from "../memory/index.ts";
import { applyGateEffects, decideParticipation, type ParticipationDecision } from "../participation/index.ts";
import {
  findLastSeq,
  findRoomRoster,
  listMessagesBetween,
  listMessagesUpTo,
  type RoomMessage,
} from "../rooms/index.ts";
import { queueRuns } from "../runs/index.ts";
import { starterOf } from "./call-view.ts";
import { type CallAgentRecord, findCall, listCallAgents, setCallAgentGate } from "./calls.repo.ts";
import { presentKey, speakingKey } from "./receive-bot-event.ts";
import { normalizeName } from "./speaker-names.ts";

type TurnDeps = Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher" | "messageAttachments" | "calls">;

/** What the call's workflow does after a line: speak the reply of this run, or wait for the next line. */
export type CallTurn =
  | { kind: "speak"; callAgentId: string; runId: string }
  | { kind: "listen"; questionPending: boolean }
  /** The line's speaker is still talking: take it again with the lines that follow, or after a short wait. */
  | { kind: "hold" };

/** How many lines of the conversation the gate reads; the Room's memory holds what is older. */
const RECENT_LINES = 20;
const RECORD_ITEMS = 40;

/** No classifier configured: every open question stays silent, as when the classifier fails (fail closed). */
const SILENT_CLASSIFIER: ProactivityClassifier = {
  model: "none",
  propose: () => Promise.reject(new Error("No proactivity classifier is configured")),
};

/**
 * #1043 (F4, F6): the participation gate for one line of the call (or a tick of time, for a question nobody answered),
 * for every agent in it, then the floor: one agent speaks at a time. Called by name wins; otherwise the surest uncalled
 * entry; any other agent that would speak raises its hand instead. The winner's run is queued with the line as its
 * trigger and the person who started the call as its requester. `mayStart` false (a line older than the newest one
 * the workflow holds) still moves every agent's state, but starts no run: the moment of that line has passed; unless
 * `mayStartIfCalled` and the line called the agent by name (voice latency, bug a): a call by name is not a moment that
 * passes, and the workflow allows it while no other line of the batch started a run.
 *
 * Voice latency, bug b: Meet may split one question into consecutive captions. With `mayHold`, a line whose speaker
 * is still talking (the meeting's speech events, which come at once, unlike captions) is `hold`: nothing is decided,
 * and the workflow takes it again with what followed. A run's trigger is the last of the consecutive lines its
 * speaker already said, so the run (whose context ends at its trigger) reads the whole question.
 */
export async function takeCallTurn(
  deps: TurnDeps,
  input: {
    workspaceId: string;
    callId: string;
    seq: number | null;
    mayStart: boolean;
    mayStartIfCalled?: boolean;
    mayHold?: boolean;
  },
): Promise<CallTurn> {
  const scope: WorkspaceScope = { workspaceId: input.workspaceId };
  const listen: CallTurn = { kind: "listen", questionPending: false };
  const services = deps.calls;
  const found = await findCall(deps.db, scope, input.callId);
  if (services === undefined || !found || found.state !== "active") return listen;
  const auth = await starterOf(deps.db, scope, found);
  if (auth === null) return listen;
  const agents = (await listCallAgents(deps.db, scope, found.id)).filter(
    (one) => one.state === "in_call" && one.botRef !== null,
  );
  if (agents.length === 0) return listen;

  const upTo = input.seq ?? (await findLastSeq(deps.db, auth, found.roomId));
  const messages = await listMessagesUpTo(deps.db, auth, { roomId: found.roomId, upTo, after: 0, limit: RECENT_LINES });
  const lines = await toLines(deps, auth, found.roomId, messages.reverse());
  const triggerLine = input.seq === null ? undefined : lines.find((line) => line.seq === input.seq);
  if (input.seq !== null && (triggerLine === undefined || triggerLine.speaker.kind !== "person")) {
    return { kind: "listen", questionPending: agents.some((one) => one.gate.pendingQuestion !== null) };
  }
  const recent = lines.filter((line) => input.seq === null || line.seq < input.seq);

  const now = deps.clock.now().getTime();
  const [speaking, present] = await deps.redis.readExpiringSets([speakingKey(found.id), presentKey(found.id)], now);
  if (
    input.mayHold === true &&
    triggerLine !== undefined &&
    (speaking ?? []).some((name) => normalizeName(name) === normalizeName(triggerLine.speaker.name))
  ) {
    deps.logger.info("call turn held", { callId: toPublicId("call", found.id), seq: input.seq, reason: "speaking" });
    return { kind: "hold" };
  }
  const roster = await findRoomRoster(deps, auth, found.roomId);
  // Who a line may address: the people of the Room, whoever is in the meeting, and whoever spoke in it.
  const spoke = lines.filter((line) => line.speaker.kind === "person").map((line) => line.speaker.name);
  const participants = [...new Set([...(roster?.people ?? []), ...(present ?? []), ...spoke])];
  const evidence = await readEvidence(deps, auth, found.roomId);
  const names = await findAgentSummaries(
    deps.db,
    auth,
    agents.map((one) => one.agentId),
  );

  const decided: Array<{ agent: CallAgentRecord; decision: ParticipationDecision; questionSeq: number | null }> = [];
  for (const agent of agents) {
    const decision = await decideParticipation(
      // A line whose moment passed (`mayStart` false) only moves the rules' state: no classifier call for it.
      input.mayStart ? (services.classifier ?? SILENT_CLASSIFIER) : SILENT_CLASSIFIER,
      {
        workspaceId: scope.workspaceId,
        roomId: found.roomId,
        profile: "call",
        now,
        agent: { id: agent.agentId, name: names.get(agent.agentId)?.name ?? "", description: "" },
        trigger: triggerLine === undefined ? { kind: "tick" } : { kind: "line", line: triggerLine },
        recent,
        participants,
        state: agent.gate,
        speechInProgress: (speaking ?? []).length > 0,
        proactivity: services.proactivity ?? "speak",
        evidence: { recordItems: evidence.record.length, collections: evidence.collections.length },
        grounding: true,
        record: evidence.record,
        collections: evidence.collections,
      },
      { signal: AbortSignal.timeout(4_000) },
    );
    if (!decision.ok) {
      deps.logger.warn("call turn refused", { callId: toPublicId("call", found.id), code: decision.error.code });
      continue;
    }
    decided.push({ agent, decision: decision.value, questionSeq: agent.gate.pendingQuestion?.seq ?? null });
  }

  const winner = pickSpeaker(decided);
  let turn: CallTurn = listen;
  for (const one of decided) {
    let decision = one.decision;
    if (decision.action === "speak" && one !== winner) {
      decision = { ...decision, action: "raise_hand", effects: { ...decision.effects, handRaised: true } };
    }
    const calledByName = decision.via === "rules" && decision.reason === "addressed";
    if (one === winner && !input.mayStart && !(input.mayStartIfCalled === true && calledByName)) {
      decision = { ...decision, action: "silent" };
    }
    await setCallAgentGate(deps.db, scope, one.agent.id, applyGateEffects(one.agent.gate, decision, now));
    deps.logger.info("call turn decided", {
      callId: toPublicId("call", found.id),
      agentId: toPublicId("agent", one.agent.agentId),
      seq: input.seq,
      at: new Date(now).toISOString(),
      action: decision.action,
      reason: decision.reason,
      via: decision.via,
      ...(decision.score === undefined ? {} : { score: decision.score }),
    });
    if (one === winner && decision.action === "speak") {
      const lineSeq = input.seq ?? one.questionSeq;
      if (lineSeq === null) continue;
      const triggerSeq =
        triggerLine === undefined ? lineSeq : await lastLineOfSpeaker(deps, auth, found.roomId, triggerLine);
      const runId = await startRun(deps, auth, found.roomId, triggerSeq, one.agent.agentId);
      if (runId !== null) {
        turn = { kind: "speak", callAgentId: one.agent.id, runId };
        deps.logger.info("call run queued", {
          callId: toPublicId("call", found.id),
          runId: toPublicId("run", runId),
          seq: triggerSeq,
          at: deps.clock.now().toISOString(),
        });
      }
    }
  }
  if (turn.kind === "listen") {
    // Only an agent in the call gets the tick of an unanswered question; one that left would wake the call forever.
    const after = await listCallAgents(deps.db, scope, found.id);
    return {
      kind: "listen",
      questionPending: after.some((one) => one.state === "in_call" && one.gate.pendingQuestion !== null),
    };
  }
  return turn;
}

/** Called by name first, in the order the agents were brought; then the highest score. */
function pickSpeaker<T extends { decision: ParticipationDecision }>(decided: T[]): T | undefined {
  const speaking = decided.filter((one) => one.decision.action === "speak");
  return (
    speaking.find((one) => one.decision.via === "rules") ??
    speaking.sort((a, b) => (b.decision.score ?? 0) - (a.decision.score ?? 0))[0]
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

/** The Room memory's items and the Room's Collections, as the starter of the call reads them: the gate's evidence. */
async function readEvidence(deps: TurnDeps, auth: AuthContext, roomId: string) {
  const memory = await listRoomMemory(deps, auth, { roomId, forContext: true });
  const collections = await listRoomCollections(deps, auth, roomId);
  return {
    record: memory.ok ? memory.value.items.slice(0, RECORD_ITEMS).map((item) => item.statement) : [],
    collections: collections.ok ? collections.value.map((one) => one.name) : [],
  };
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

/** How many lines after a trigger may continue it: a split question is two or three captions, never many. */
const CONTINUATION_LINES = 4;

/**
 * Voice latency, bug b: the last line of the run of consecutive lines `line`'s speaker said from it on, already in the
 * Room; `line` itself when another speaker, or a message, came next.
 */
async function lastLineOfSpeaker(deps: TurnDeps, auth: AuthContext, roomId: string, line: GateLine): Promise<number> {
  const after = await listMessagesBetween(deps.db, auth, {
    roomId,
    from: line.seq + 1,
    to: line.seq + 1_000,
    limit: CONTINUATION_LINES,
  });
  let last = line.seq;
  for (const next of after) {
    if (next.speaker === undefined || normalizeName(next.speaker) !== normalizeName(line.speaker.name)) break;
    last = next.seq;
  }
  return last;
}
