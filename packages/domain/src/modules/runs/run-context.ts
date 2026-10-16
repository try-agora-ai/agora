import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries, findAgentVersionById } from "../agents/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { listMessagesUpTo, type RoomMessage } from "../rooms/index.ts";
import { findRun } from "./runs.repo.ts";

/** What a run sends to the model (#18, item 5). */
export type RunContext = { systemPrompt: string; model: string; messages: string[] };

const PAGE = 100;

/**
 * A rough count of tokens: about four characters each in English. It only decides how much of a long conversation
 * goes, so being off by a little costs a message more or less, never a failure.
 */
const tokensOf = (line: string) => Math.ceil(line.length / 4);

/**
 * The context of a run: the instructions of the agent's version the run was asked with, and the Room's messages up
 * to the request (`trigger_seq`) in the Room's order, each as `[Name]: text`. Nothing written after the request
 * goes. #18 decision: of a long conversation, the newest messages that fit in `contextTokens` go, and the request
 * always goes, even alone over the budget; summarizing older history comes later.
 */
export async function buildRunContext(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  input: { runId: string; contextTokens: number },
): Promise<Result<RunContext, { code: "run_not_found" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  const version = await findAgentVersionById(deps.db, auth, run.agentVersionId);
  // The run's version is in the same workspace by a foreign key, and versions are never deleted.
  if (!version) throw new Error("The agent version of a run was not found");

  // A person's name and an agent's (#19: the agents' replies) by id; uuids of both kinds never collide.
  const names = new Map<string, string>();
  const lineOf = (message: RoomMessage) =>
    `[${(message.author.type === "system" ? undefined : names.get(message.author.id)) ?? "Someone"}]: ${message.text}`;
  const lines: string[] = [];
  let tokens = 0;
  let upTo = run.triggerSeq;
  reading: for (;;) {
    const page = await listMessagesUpTo(deps.db, auth, { roomId: run.roomId, upTo, limit: PAGE });
    const unknown = (type: "user" | "agent") => [
      ...new Set(
        page.flatMap((message) =>
          message.author.type === type && !names.has(message.author.id) ? [message.author.id] : [],
        ),
      ),
    ];
    for (const [id, name] of await findPeopleNamesEverInWorkspace(deps.db, auth, unknown("user"))) names.set(id, name);
    for (const [id, agent] of await findAgentSummaries(deps.db, auth, unknown("agent"))) names.set(id, agent.name);
    for (const message of page) {
      const line = lineOf(message);
      if (lines.length > 0 && tokens + tokensOf(line) > input.contextTokens) break reading;
      lines.push(line);
      tokens += tokensOf(line);
    }
    const oldest = page.at(-1);
    if (page.length < PAGE || !oldest) break;
    upTo = oldest.seq - 1;
  }

  return ok({
    systemPrompt: version.instructions,
    model: version.model,
    messages: lines.reverse(),
  });
}
