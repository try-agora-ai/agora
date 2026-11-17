import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import { readRunReplyText } from "../runs/index.ts";
import { starterOf } from "./call-view.ts";
import { findCall, listCallAgents } from "./calls.repo.ts";

/** A reply as it sounds: no markdown, no citation marks, no links. */
function toSpokenText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[(\d+)\]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`#>]+/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** About how long a spoken text lasts, to let it finish before the call's next turn: ~14 characters a second. */
const spokenMs = (text: string) => Math.min(60_000, Math.round((text.length / 14) * 1000) + 500);

/**
 * #1043 (F4): the reply of a run of the call, spoken by its agent's bot: still `working`, `ended` without a reply, or
 * `spoken` with about how long it lasts. Played once per run, so a retried step does not say it twice.
 */
export async function speakCallReply(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls">,
  input: { workspaceId: string; callId: string; callAgentId: string; runId: string },
): Promise<{ status: "working" } | { status: "ended" } | { status: "spoken"; durationMs: number }> {
  const scope = { workspaceId: input.workspaceId };
  const services = deps.calls;
  const found = await findCall(deps.db, scope, input.callId);
  if (services?.speech === undefined || !found || found.state !== "active") return { status: "ended" };
  const auth = await starterOf(deps.db, scope, found);
  if (auth === null) return { status: "ended" };
  const reply = await readRunReplyText(deps, auth, input.runId);
  if (reply.status !== "replied") return reply;
  const agent = (await listCallAgents(deps.db, scope, found.id)).find((one) => one.id === input.callAgentId);
  if (agent?.botRef == null || agent.state !== "in_call") return { status: "ended" };
  const text = toSpokenText(reply.text);
  if (text === "") return { status: "ended" };
  const playedKey = `call-spoken:${input.runId}`;
  // Atomic: a retried or doubled step never says the reply twice.
  const now = deps.clock.now().getTime();
  if (!(await deps.redis.addToExpiringSet(playedKey, "1", now + 86_400_000, 86_400_000))) {
    return { status: "spoken", durationMs: 0 };
  }
  const ids = { callId: toPublicId("call", found.id), runId: toPublicId("run", input.runId) };
  const startedAt = performance.now();
  try {
    const mp3 = await services.speech.synthesize(text, { signal: AbortSignal.timeout(20_000) });
    const synthesizedMs = Math.round(performance.now() - startedAt);
    await services.meetingBot.playAudio(agent.botRef, mp3);
    deps.logger.info("call reply spoken", { ...ids, synthesizedMs, chars: text.length, voice: services.speech.voice });
  } catch (error) {
    deps.logger.warn("call reply not spoken", { ...ids, ...errorFields(error) });
    return { status: "ended" };
  }
  return { status: "spoken", durationMs: spokenMs(text) };
}
