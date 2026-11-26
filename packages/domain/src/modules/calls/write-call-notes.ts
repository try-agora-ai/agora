import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import type { AgentUsage } from "../../ports/agent-runtime.ts";
import { MeetingNotesWriterError } from "../../ports/meeting-notes-writer.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { hasModelCredits, recordModelUsage } from "../billing/index.ts";
import { findPeopleNames } from "../identity/index.ts";
import { listActiveMemberIds, listAgentRepliesTo, listCallUtterances } from "../rooms/index.ts";
import { starterOf } from "./call-view.ts";
import { findCall, findCallNotes, saveCallNotes } from "./calls.repo.ts";

/** #1338: how long the call's workflow waits before it asks again for notes paused out of credits. */
const NOTES_CREDIT_RETRY_MS = 15 * 60_000;

/** The most lines sent to the notes writer: the end of a very long call matters most, and the rest still has its page. */
const MOST_LINES = 1500;

/**
 * #1043: the notes of a call that ended (summary, decisions, tasks with owner and deadline, open questions), written
 * once from its transcript and kept on the call for its page in Meetings. A call with no line, or no writer
 * configured, has none; a writer that fails leaves the call without notes, and the agent's summary in the Room stands.
 */
export async function writeCallNotes(
  deps: Pick<Deps, "db" | "clock" | "logger" | "calls" | "billing">,
  input: {
    workspaceId: string;
    callId: string;
    /** #1338: the Temporal attempt of the step, the key of the notes' usage event; a fresh id without one. */
    attempt?: string;
  },
): Promise<{ status: "written" | "already" | "skipped" } | { status: "out_of_credits"; retryInMs: number }> {
  const scope: WorkspaceScope = { workspaceId: input.workspaceId };
  const writer = deps.calls?.notesWriter;
  const found = await findCall(deps.db, scope, input.callId);
  if (writer === undefined || found?.state !== "ended") return { status: "skipped" };
  if ((await findCallNotes(deps.db, scope, found.id)) !== null) return { status: "already" };
  const auth = await starterOf(deps.db, scope, found);
  if (auth === null) return { status: "skipped" };
  const utterances = await listCallUtterances(deps.db, auth, found.roomId, found.id);
  if (utterances.length === 0) return { status: "skipped" };
  // #1389: an agent's answer is a message.posted replying to the line, not a call.utterance. The bridge never writes
  // an agent's track (ADR-0140). Without the reply, a question the agent answered is written as open.
  const replies = await listAgentRepliesTo(
    deps.db,
    auth,
    found.roomId,
    utterances.map((line) => line.seq),
  );
  const agents = await findAgentSummaries(deps.db, auth, [...new Set(replies.map((reply) => reply.agentId))]);
  const transcript = [
    ...utterances.map((line) => ({ seq: line.seq, speaker: line.payload.speaker.name, text: line.payload.text })),
    ...replies.map((reply) => ({
      seq: reply.seq,
      speaker: agents.get(reply.agentId)?.name ?? "Agent",
      text: reply.text,
    })),
  ].sort((left, right) => left.seq - right.seq);
  const memberIds = await listActiveMemberIds(deps.db, auth, found.roomId);
  const names = await findPeopleNames(deps.db, auth, memberIds);
  const speakers = transcript.map((line) => line.speaker);
  const ids = { callId: toPublicId("call", found.id) };
  // #1338: out of credits with the switch on, the notes wait: the call's workflow asks again later.
  if (!(await hasModelCredits(deps, scope))) {
    deps.logger.info("call notes paused", { ...ids, reason: "out_of_credits" });
    return { status: "out_of_credits", retryInMs: NOTES_CREDIT_RETRY_MS };
  }
  const record = async (usage: AgentUsage | undefined) => {
    if (usage === undefined) return;
    await recordModelUsage(deps, scope, {
      source: "call_notes",
      subject: ids.callId,
      attempt: input.attempt ?? uuidv7(deps.clock.now()),
      call: 1,
      model: writer.model,
      usage,
      roomId: found.roomId,
      requestedBy: auth.userId,
    });
  };
  let written: Awaited<ReturnType<typeof writer.write>>;
  try {
    written = await writer.write(
      {
        lines: transcript.slice(-MOST_LINES).map(({ speaker, text }) => ({ speaker, text })),
        people: [...new Set([...names.values(), ...speakers])],
      },
      { signal: AbortSignal.timeout(90_000) },
    );
  } catch (error) {
    // #1338: a refused answer was still charged: its usage is recorded all the same.
    if (error instanceof MeetingNotesWriterError) await record(error.usage);
    deps.logger.warn("call notes not written", { ...ids, ...errorFields(error) });
    return { status: "skipped" };
  }
  const { usage, ...notes } = written;
  await record(usage);
  try {
    const saved = await saveCallNotes(deps.db, scope, found.id, notes);
    deps.logger.info("call notes written", {
      ...ids,
      decisions: notes.decisions.length,
      tasks: notes.tasks.length,
      openQuestions: notes.openQuestions.length,
      model: writer.model,
    });
    return { status: saved ? "written" : "already" };
  } catch (error) {
    deps.logger.warn("call notes not written", { ...ids, ...errorFields(error) });
    return { status: "skipped" };
  }
}
