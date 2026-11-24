import { StoredAgentAssist } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AgentAssistAsk } from "../../ports/agent-assistant.ts";
import type { AgentRuntime, AgentUsage } from "../../ports/agent-runtime.ts";
import type { AgoraHelpPages } from "./agora-help.ts";
import { METIS_PLATFORM_SKILLS } from "./platform-skills.ts";

// #761, ADR-0083: the Run Worker's half of Metis in the agent's editor, as the draft's rewrite (ADR-0084): the ask and
// the answer pass by Valkey under ids, for a short time; neither goes to Temporal's history nor to a log.

/** How long an ask and its answer wait in Valkey. */
export const ASK_TTL_SECONDS = 120;

/** How long the model has to answer: a person waits for it, the editor open. */
const MODEL_DEADLINE_MS = 45_000;

/** The ceiling of tokens the model writes in an answer: whole instructions of 20,000 characters fit in it. */
const MAX_OUTPUT_TOKENS = 8_000;

/**
 * #766: how many calls to the model an answer may take: the "Agora help" Skill reads the guide's start and a page or
 * two before Metis answers.
 */
const MAX_MODEL_CALLS = 4;

/**
 * #1338: the calls to the model an assist made, each one's usage, for the Run Worker to record as usage events
 * (`recordAssistUsage`); none for an ask that was gone.
 */
export type AssistCalls = { model: string | null; used: AgentUsage[] };

/** Bound to the workspace and the person who asked, besides the ask's own id. */
export const askKey = (ask: AgentAssistAsk) => `agent-assist:${ask.workspaceId}:${ask.userId}:${ask.requestId}`;
export const answerKey = (ask: AgentAssistAsk) => `${askKey(ask)}:result`;

/**
 * Takes the ask left for `ask`, has the model answer it, reading the guide of its "Agora help" Skill when it needs to,
 * with the ceiling of tokens and of calls, and leaves the answer next to it; answers the calls it made (#1338). An ask gone, a model that fails, or one that answers nothing, leaves no answer.
 */
export async function writeAgentAssist(
  deps: Pick<Deps, "redis"> & { agentRuntime: AgentRuntime; agoraHelp: AgoraHelpPages },
  ask: AgentAssistAsk,
): Promise<AssistCalls> {
  const stored = await deps.redis.take(askKey(ask));
  if (stored === null) return { model: null, used: [] };
  const asked = StoredAgentAssist.parse(JSON.parse(stored));
  let reply: Awaited<ReturnType<AgentRuntime["reply"]>>;
  let calls = 1;
  const used: AgentUsage[] = [];
  try {
    reply = await deps.agentRuntime.reply({
      workspaceId: ask.workspaceId,
      systemPrompt: asked.systemPrompt,
      messages: asked.messages,
      model: asked.model,
      signal: AbortSignal.timeout(MODEL_DEADLINE_MS),
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      // The ceiling holds for the reply too: a call that wrote past it ends the reply there, with no answer.
      afterModelCall: (usage) => {
        used.push(usage);
        return usage.outputTokens <= MAX_OUTPUT_TOKENS;
      },
      // #766: Metis has the tool of its "Agora help" Skill, and reads the guide in a few calls at most.
      tools: METIS_PLATFORM_SKILLS.flatMap(({ tools }) => tools(deps.agoraHelp)),
      mayCallModelAgain: () => ++calls <= MAX_MODEL_CALLS,
      onProgress: () => undefined,
    });
  } catch {
    // ADR-0014: the error is not kept, since the provider's message may quote the draft; no answer is left.
    return { model: asked.model, used };
  }
  const text = reply.kind === "finished" ? reply.text.trim() : "";
  // The API leaves an empty mark where the answer goes while it waits, and takes it when it stops waiting: an answer
  // that comes later finds no mark and is not left behind. An empty answer leaves the mark as it was: no answer.
  await deps.redis.replaceExpiring(answerKey(ask), text, ASK_TTL_SECONDS);
  return { model: asked.model, used };
}
