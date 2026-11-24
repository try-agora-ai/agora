import { err, ok, type Result } from "../../platform/result.ts";
import type { AgentUsage } from "../../ports/agent-runtime.ts";
import { type TurnJudge, TurnJudgeError, type TurnJudgement, type TurnJudgeReason } from "../../ports/turn-judge.ts";
import { asksToBeQuiet, callsByName, isAcknowledgement, isQuestion, namesJoined, saysName } from "./addressing.ts";
import { type AgentGateState, EMPTY_GATE_STATE } from "./gate-state.ts";
import { type Line, refuseSnapshot, type SnapshotRefusal } from "./snapshot.ts";

// #1328: one turn-taking decider for a Room's chat and for a call (founder's decision, 2026-11-24: a natural
// conversation in both). Given the recent lines, who is present (people, and agents with their descriptions) and the
// channel, it decides for every agent at once: answer, or stay silent, with the reason. Rules in code decide the plain
// cases at no latency (called by name, asked to be quiet, a line of an agent, said to someone else, only thanks, one
// person, a direct follow-up to an agent, a question plainly to the group with one agent); a judge decides the rest:
// whether the line is to the agents (and which one answers) or between the people. Pure but for the judge: no database,
// no clock, no text in logs.

type Agent = { id: string; name: string; description: string };

export type TurnInput = {
  workspaceId: string;
  roomId: string;
  /** "text" is a Room's chat; "voice" is a call, whose lines are live captions. */
  channel: "text" | "voice";
  now: number;
  /** The agents present, in the order they were brought. */
  agents: Agent[];
  /** The names of the people present: the active members of the Room, or the people in the call. */
  people: string[];
  /** The agents the line @mentions, by id (the chat's composer); a mention calls the agent as its name does. */
  mentions: string[];
  /** A new line, or (a call) a tick of time with no new line, to see whether a question went unanswered. */
  trigger: { kind: "line"; line: Line } | { kind: "tick" };
  /** The lines before the trigger, oldest first. */
  recent: Line[];
  /** Each agent's state by id: asked to be quiet, a question pending; absent is an agent new to the conversation. */
  states: Record<string, AgentGateState>;
  /**
   * How the agents enter uncalled: "natural" answers what is said to them or to the group; "raise_hand" (a call's meeting
   * setting) caps that at a raised hand; "called_only" (the Room's switch) answers only when called by name. Called by
   * name, an agent always answers.
   */
  mode: "natural" | "raise_hand" | "called_only";
  /** How long a question in a call waits for a person to answer it before an agent may; the chat does not wait. */
  questionWaitMs?: number;
};

type TurnReason =
  | "addressed"
  | "asked_to_be_quiet"
  | "agent_author"
  | "addressed_to_someone_else"
  | "called_only"
  | "acknowledgement"
  | "silenced"
  | "one_to_one"
  | "question_pending"
  | "nothing_pending"
  | "judge_failed"
  | "floor_taken"
  | "cap_reached"
  | TurnJudgeReason;

type AgentTurn = {
  agentId: string;
  action: "silent" | "raise_hand" | "speak";
  reason: TurnReason;
  /** The agent's state after the decision, for the caller to keep. */
  state: AgentGateState;
};

export type TurnDecision = {
  agents: AgentTurn[];
  /** "judge" when the judge was asked for this line. */
  via: "rules" | "judge";
  /** The judge's model, when it was asked. */
  model?: string;
  /** #1338: what the judge's call cost, when it answered and said: the caller records it as a usage event. */
  usage?: AgentUsage;
  /** Set when a question waits for a person (a call): tick after this long to see whether it went unanswered. */
  waitMs?: number;
};

/** Asked to be quiet, an agent keeps out on its own for this long; called by name, it answers (2026-11-12, ADR-0117). */
const QUIET_FOR_MS = { text: 60 * 60_000, voice: 10 * 60_000 };
/**
 * #1328: in the chat, an agent that already wrote this many lines in the window enters no more uncalled (it still
 * answers a call by name, a follow-up, or one person alone): a busy agent does not take over the Room.
 */
const TEXT_UNCALLED_CAP = { lines: 5, windowMs: 10 * 60_000 };
/** The reasons of an entry nobody called for; the cap of the chat counts only these. */
const CALLED: ReadonlySet<TurnReason> = new Set(["addressed", "one_to_one"]);
/** How many of the last lines the judge reads; older ones are the Room memory's job. */
const JUDGE_LINES = 10;

type Pending = {
  kind: "judge";
  mustAnswer: boolean;
  candidates: Agent[];
  reasonIfChosen?: TurnReason;
  /** #1354: "only when called", the candidates' names said: a candidate answers only if the line is to it. */
  calledOnly?: true;
};

/** The rules' outcome: the agents that answer and why, or a line only the judge can decide. */
type RulesOutcome =
  | { kind: "final"; speak: Agent[]; reason: TurnReason; silentReason: TurnReason; waitQuestion?: Line }
  | Pending;

/** The plain cases, decided in code; what they leave open is the judge's. */
function decideTurnByRules(input: TurnInput): Result<RulesOutcome, SnapshotRefusal> {
  const refusal = refuseSnapshot(input);
  if (refusal !== null) return err(refusal);
  const silencedNow = (agent: Agent) => silenced(input, agent);
  const final = (speak: Agent[], reason: TurnReason, silentReason: TurnReason = reason) =>
    ok<RulesOutcome>({ kind: "final", speak, reason, silentReason });

  let line: Line;
  let unanswered = false;
  if (input.trigger.kind === "tick") {
    // A tick only matters for a question nobody answered in its wait (a call); it is then decided as its own line.
    const due = dueQuestion(input);
    if (due === null) return final([], "nothing_pending");
    line = due;
    unanswered = true;
  } else {
    line = input.trigger.line;
  }

  // An agent never answers another agent uncalled, and a line of an agent never calls one (#18, item 1): no loop.
  if (line.speaker.kind === "agent") return final([], "agent_author");
  // Founder's decision (2026-11-24, ADR-0117): rules decide only the plain cases; anything a choice of words could
  // turn either way goes to the judge, which the evaluation set measures. A request to be quiet, by name, wins.
  if (asksToBeQuiet(line.text) && input.agents.some((agent) => callsByName(line.text, agent.name, { loose: true }))) {
    return final([], "asked_to_be_quiet", "addressed_to_someone_else");
  }
  const everyone = [...input.people, ...input.agents.map((agent) => agent.name)];
  const thanks = isAcknowledgement(line.text, everyone);
  const named = namedAgents(input, line);
  const others = input.people.filter((name) => name !== line.speaker.name);
  // Called by @mention, or by name in a call or a direct question: those agents answer, in any mode. Thanks by name
  // calls for nothing: the judge says, and in "only when called" nobody answers it.
  if (named.length > 0 && !thanks) return final(named, "addressed", "addressed_to_someone_else");
  if (named.length === 0 && others.some((name) => callsByName(line.text, name))) {
    return final([], "addressed_to_someone_else");
  }
  if (input.mode === "called_only") {
    // #1354 (founder's decision, 2026-11-24): the name said and the judge reading the line as to that agent is a call,
    // with no new rule of words: captions drop the pause after a name ("atlas faz um resumo").
    const said = thanks ? [] : input.agents.filter((agent) => saysName(line.text, agent.name));
    if (said.length === 0) return final([], "called_only");
    return ok({ kind: "judge", mustAnswer: false, candidates: said, reasonIfChosen: "addressed", calledOnly: true });
  }
  const free = input.agents.filter((agent) => !silencedNow(agent));
  if (free.length === 0) return final([], "silenced");

  const before = input.recent.filter((one) => one.seq < line.seq);
  const lastAgent = lastAgentToSpeak(before, free);
  // The agent that answers a line meant for any of them: the one already talking, else the first brought.
  const host = lastAgent ?? free[0];
  if (host === undefined) return final([], "silenced");
  if (input.people.length <= 1 && !thanks) {
    // Alone with the agents, every line of the person is to them; which one is the judge's when it is not plain.
    if (free.length === 1 || lastAgent !== undefined) return final([host], "one_to_one");
    return ok({ kind: "judge", mustAnswer: true, candidates: free, reasonIfChosen: "one_to_one" });
  }
  // In a call, a question is the people's to answer first; the time rule, not a model, says it went unanswered
  // (#1307). The chat is read at its own pace: it does not wait.
  if (input.channel === "voice" && !unanswered && !thanks && isQuestion(line.text)) {
    return ok({
      kind: "final",
      speak: [],
      reason: "question_pending",
      silentReason: "question_pending",
      waitQuestion: line,
    });
  }
  // A question nobody answered may still have been to someone in particular: the judge says, free to keep silent.
  return ok({ kind: "judge", mustAnswer: false, candidates: free });
}

/**
 * The turn of every agent for one line (or tick): the rules, then, for what they leave open, the judge once. A judge
 * that fails keeps every agent silent for that line, without a retry: a late answer comes after the moment (ADR-0117).
 */
export async function decideTurn(
  judge: TurnJudge | undefined,
  input: TurnInput,
  options: { signal: AbortSignal },
): Promise<Result<TurnDecision, SnapshotRefusal>> {
  const rules = decideTurnByRules(input);
  if (!rules.ok) return rules;
  const outcome = rules.value;
  if (outcome.kind === "final") {
    const decision = settle(input, outcome.speak, outcome.reason, outcome.silentReason, outcome.waitQuestion);
    return ok({ ...decision, via: "rules" });
  }

  // Without a judge (none configured), a line the rules leave open stays between the people.
  if (judge === undefined) {
    if (outcome.calledOnly) return ok({ ...settle(input, [], "called_only", "called_only"), via: "rules" });
    const chosen = outcome.mustAnswer ? outcome.candidates.slice(0, 1) : [];
    const reason = chosen.length > 0 ? (outcome.reasonIfChosen ?? "to_an_agent") : "between_people";
    return ok({ ...settle(input, chosen, reason, chosen.length > 0 ? "floor_taken" : reason), via: "rules" });
  }
  const lines = input.trigger.kind === "line" ? [...input.recent, input.trigger.line] : questionLines(input);
  let judged: TurnJudgement | "failed";
  // #1338: a refused answer was still charged: its usage goes back with the failure.
  let refusedUsage: AgentUsage | undefined;
  try {
    judged = await judge.judge(
      {
        channel: input.channel,
        // #1354: in "only when called", the judge chooses only among the agents named in the line.
        agents: (outcome.calledOnly ? outcome.candidates : input.agents).map(({ name, description }) => ({
          name,
          description,
        })),
        people: input.people,
        lines: lines.slice(-JUDGE_LINES).map((one) => ({ speaker: one.speaker.name, text: one.text })),
        mustAnswer: outcome.mustAnswer,
      },
      options,
    );
  } catch (error) {
    judged = "failed";
    if (error instanceof TurnJudgeError) refusedUsage = error.usage;
  }
  const via = { via: "judge" as const, model: judge.model };
  if (judged === "failed") {
    const failed = { ...settle(input, [], "judge_failed", "judge_failed"), ...via };
    return ok(refusedUsage === undefined ? failed : { ...failed, usage: refusedUsage });
  }
  if (outcome.calledOnly) {
    // Only "to an agent" is a call; a line about the agent, or in its subject, keeps everyone out (#1354).
    const called =
      judged.reason === "to_an_agent"
        ? judged.agents.flatMap((name) => outcome.candidates.filter((agent) => agent.name === name))
        : [];
    const decision = settle(input, called, "addressed", "called_only");
    return ok({ ...decision, ...via, ...(judged.usage && { usage: judged.usage }) });
  }
  let chosen = judged.agents.flatMap((name) => outcome.candidates.filter((agent) => agent.name === name));
  // A judge that names no one where an agent must answer: the one of the candidates first brought.
  if (chosen.length === 0 && outcome.mustAnswer) chosen = outcome.candidates.slice(0, 1);
  const reason = outcome.reasonIfChosen ?? judged.reason;
  const silentReason: TurnReason = chosen.length > 0 ? "floor_taken" : judged.reason;
  return ok({ ...settle(input, chosen, reason, silentReason), ...via, ...(judged.usage && { usage: judged.usage }) });
}

/** Every agent's turn and next state, once the speakers are known. */
function settle(
  input: TurnInput,
  speak: Agent[],
  reason: TurnReason,
  silentReason: TurnReason,
  waitQuestion?: Line,
): Omit<TurnDecision, "via"> {
  const line = input.trigger.kind === "line" ? input.trigger.line : undefined;
  const quietAsked = line !== undefined && reason === "asked_to_be_quiet";
  const calledNow = (agent: Agent) =>
    line !== undefined &&
    (quietAsked
      ? callsByName(line.text, agent.name, { loose: true })
      : namedAgents(input, line).some((one) => one.id === agent.id));
  const agents = input.agents.map((agent): AgentTurn => {
    const before = input.states[agent.id] ?? EMPTY_GATE_STATE;
    const state: AgentGateState = { ...before };
    // Any line of a person answers the pending question, or moves past it; a tick took its one chance.
    if (input.trigger.kind === "tick" || line?.speaker.kind === "person") state.pendingQuestion = null;
    if (waitQuestion !== undefined) state.pendingQuestion = { seq: waitQuestion.seq, askedAt: waitQuestion.at };
    if (quietAsked && calledNow(agent)) state.silencedUntil = input.now + QUIET_FOR_MS[input.channel];
    else if (reason === "addressed" && calledNow(agent)) state.silencedUntil = null;
    const speaks = speak.some((one) => one.id === agent.id);
    if (!speaks) {
      const own = quietAsked && calledNow(agent) ? "asked_to_be_quiet" : silentFor(input, agent, silentReason);
      return { agentId: agent.id, action: "silent", reason: own, state };
    }
    if (input.channel === "text" && !CALLED.has(reason) && overCap(input, agent)) {
      return { agentId: agent.id, action: "silent", reason: "cap_reached", state };
    }
    const uncalled = reason !== "addressed";
    if (uncalled && input.mode === "raise_hand") {
      return { agentId: agent.id, action: "raise_hand", reason, state: { ...state, handRaised: true } };
    }
    return {
      agentId: agent.id,
      action: "speak",
      reason,
      state: { ...state, lastSpokeAt: input.now, handRaised: false },
    };
  });
  return waitQuestion === undefined ? { agents } : { agents, waitMs: input.questionWaitMs ?? 0 };
}

/** The reason an agent stays silent: its own silence, when asked to be quiet, else the line's. */
function silentFor(input: TurnInput, agent: Agent, reason: TurnReason): TurnReason {
  const own = ["one_to_one", "floor_taken", "to_the_group", "to_an_agent", "agent_expertise"];
  return own.includes(reason) && silenced(input, agent) ? "silenced" : reason;
}

/** The agents the line calls: by @mention, or by name, a name said exactly winning over one a letter off (#1307). */
function namedAgents(input: TurnInput, line: Line): Agent[] {
  if (line.speaker.kind !== "person") return [];
  const exact = input.agents.filter(
    (agent) => input.mentions.includes(agent.id) || callsByName(line.text, agent.name, { exact: true }),
  );
  if (exact.length > 0) return withJoined(input, line, exact);
  // A person present named exactly wins over an agent's name a letter off ("Alice" calls Alice, not Alise).
  if (input.people.some((name) => name !== line.speaker.name && callsByName(line.text, name, { exact: true }))) {
    return [];
  }
  return withJoined(
    input,
    line,
    input.agents.filter((agent) => callsByName(line.text, agent.name)),
  );
}

/** The called agents and those named with them in one call: "Atlas e Lumi, …", "lumi and nina i want each…". */
function withJoined(input: TurnInput, line: Line, called: Agent[]): Agent[] {
  if (called.length === 0) return called;
  const joined = namesJoined(
    line.text,
    input.agents.map((agent) => agent.name),
  );
  if (joined.length < 2) return called;
  return input.agents.filter((agent) => called.includes(agent) || joined.includes(agent.name));
}

/**
 * Whether the agent was asked to be quiet and the time has not passed: by its state, or, in the chat, which keeps no
 * state, by a line of the recent ones that asked it and no later line that called it (founder's decision, 2026-11-12).
 */
function silenced(input: TurnInput, agent: Agent): boolean {
  const until = input.states[agent.id]?.silencedUntil ?? null;
  if (until !== null && input.now < until) return true;
  for (const line of [...input.recent].reverse()) {
    if (line.speaker.kind !== "person") continue;
    if (asksToBeQuiet(line.text) && callsByName(line.text, agent.name, { loose: true })) {
      return input.now - line.at < QUIET_FOR_MS[input.channel];
    }
    // A later call ends the silence.
    if (namedAgents(input, line).some((one) => one.id === agent.id)) return false;
  }
  return false;
}

/** Whether the agent wrote the chat's cap of lines within its window, before this decision. */
function overCap(input: TurnInput, agent: Agent): boolean {
  const since = input.now - TEXT_UNCALLED_CAP.windowMs;
  const own = input.recent.filter((line) => line.speaker.kind === "agent" && line.speaker.id === agent.id);
  return own.filter((line) => line.at >= since).length >= TEXT_UNCALLED_CAP.lines;
}

/** The agent, of `agents`, that spoke last in the lines: the people are already talking with it. */
function lastAgentToSpeak(lines: Line[], agents: Agent[]): Agent | undefined {
  const last = lines.findLast((line) => line.speaker.kind === "agent");
  return agents.find((agent) => agent.id === last?.speaker.id || agent.name === last?.speaker.name);
}

/** The question that went unanswered in its wait, from any agent's state: the line asked, read by its seq. */
function dueQuestion(input: TurnInput): Line | null {
  const wait = input.questionWaitMs ?? 0;
  for (const agent of input.agents) {
    const pending = input.states[agent.id]?.pendingQuestion ?? null;
    if (pending === null || input.now - pending.askedAt < wait) continue;
    const asked = input.recent.find((line) => line.seq === pending.seq);
    if (asked !== undefined) return asked;
  }
  return null;
}

/** On a tick, the judge reads up to the question nobody answered, not what was written after it. */
function questionLines(input: TurnInput): Line[] {
  const asked = dueQuestion(input);
  return asked === null ? input.recent : input.recent.filter((line) => line.seq <= asked.seq);
}
