import { MetisAnswer, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { hasModelCredits } from "../billing/index.ts";
import type { RunSkill } from "../library/index.ts";
import { ASK_TTL_SECONDS, answerKey, askKey } from "./agent-assists.ts";
import { METIS_PLATFORM_SKILLS } from "./platform-skills.ts";

// #761, #764, ADR-0083: what Metis does the same in the agent's and the Skill's editor. The ask goes to Valkey for two
// minutes under a new id, the Run Worker has the workspace's model answer it there (`writeAgentAssist`, one workflow
// for both editors), and the answer comes back. Neither the draft, the conversation nor the answer is logged (ADR-0014).

/**
 * #766, ADR-0083: the Skill of origin Agora equipped on Metis, in both editors, as a run gives an agent its Skills; the
 * Run Worker gives Metis its tool (`writeAgentAssist`).
 */
export const metisSkills = (entries: ReadonlyArray<{ skill: RunSkill }> = METIS_PLATFORM_SKILLS) =>
  entries
    .map(({ skill }) => `Your Skill "${skill.name}". When to use: ${skill.whenToUse}\n${skill.instructions}`)
    .join("\n\n");

export type AssistError =
  | { code: "not_found" }
  | { code: "rate_limited"; retryAfterSeconds: number }
  | { code: "agent_assist_unavailable" }
  /** #1338: the workspace is out of credits with the billing switch on. */
  | { code: "out_of_credits" };

/** How many times a person asks Metis in a minute, at most, in both editors together, as the draft's rewrite. */
const PER_MINUTE = 10;

/** What the log says of an ask: who asked and from which editor. */
type AskLog = { userId: string; target: "agent" | "skill" };

export const askLogOf = (auth: AuthContext, target: AskLog["target"]): AskLog => ({
  userId: toPublicId("user", auth.userId),
  target,
});

/** The conversation of the tab as the model reads it, after the draft: who said each message, then what. */
export const conversation = (messages: Array<{ from: "person" | "metis"; text: string }>) =>
  messages.map((message) => `[${message.from === "person" ? "Person" : "Metis"}]: ${message.text}`);

/** Counts the ask; past the limit, `rate_limited` with the seconds until the minute ends. */
export async function countAsk(
  deps: Pick<Deps, "redis" | "logger">,
  auth: AuthContext,
  log: AskLog,
): Promise<Result<null, AssistError>> {
  const hits = await deps.redis.countInWindow(`metis-assist-limit:${auth.workspaceId}:${auth.userId}`, 60);
  if (hits.count <= PER_MINUTE) return ok(null);
  deps.logger.info("metis assist", { ...log, outcome: "rate_limited" });
  return err({ code: "rate_limited", retryAfterSeconds: hits.secondsLeft });
}

/** The model's answer as JSON, also inside a fenced block; otherwise its text alone, with no suggestion. */
async function answerOf(reply: string): Promise<{ text: string; suggestions: unknown[] }> {
  // A fenced block: the lines between its first line ("```json") and its closing fence.
  const body = reply.startsWith("```") ? reply.slice(reply.indexOf("\n") + 1, reply.lastIndexOf("```")) : reply;
  // Text that is not JSON reads as no answer of ours.
  const parsed: unknown = await Promise.resolve()
    .then(() => JSON.parse(body))
    .catch(() => undefined);
  const answer = MetisAnswer.safeParse(parsed);
  return answer.success ? answer.data : { text: reply, suggestions: [] };
}

/**
 * Has `model` answer the ask, with Metis's instructions and the person's lists in `systemPrompt` and the draft and the
 * conversation in `messages`; the suggestions come back unchecked, for the caller to keep only what the person may
 * choose. Without a model, or with no answer in time, `agent_assist_unavailable`.
 */
export async function askModel(
  deps: Pick<Deps, "db" | "billing" | "logger" | "redis" | "clock" | "agentAssistant">,
  auth: AuthContext,
  log: AskLog,
  input: { model: string | undefined; systemPrompt: string; messages: string[] },
): Promise<Result<{ text: string; suggestions: unknown[] }, AssistError>> {
  if (input.model === undefined) {
    deps.logger.info("metis assist", { ...log, outcome: "no_model" });
    return err({ code: "agent_assist_unavailable" });
  }
  // #1338: the assist's calls are billed to the workspace; out of credits, it is refused before the model is asked.
  if (!(await hasModelCredits(deps, auth))) {
    deps.logger.info("metis assist", { ...log, outcome: "out_of_credits" });
    return err({ code: "out_of_credits" });
  }
  const ask = { workspaceId: auth.workspaceId, userId: auth.userId, requestId: uuidv7(deps.clock.now()) };
  const stored = JSON.stringify({ model: input.model, systemPrompt: input.systemPrompt, messages: input.messages });
  await deps.redis.putExpiring(askKey(ask), stored, ASK_TTL_SECONDS);
  // The mark the Run Worker writes the answer over, there only while the API waits (`writeAgentAssist`).
  await deps.redis.putExpiring(answerKey(ask), "", ASK_TTL_SECONDS);
  const answered = await deps.agentAssistant.assist(ask);
  const taken = await deps.redis.take(answerKey(ask));
  // An ask the Run Worker never took leaves now, not when its time runs out.
  await deps.redis.take(askKey(ask));
  if (!taken) {
    deps.logger.info("metis assist", { ...log, outcome: answered ? "unavailable" : "worker_unavailable" });
    return err({ code: "agent_assist_unavailable" });
  }
  return ok(await answerOf(taken));
}
