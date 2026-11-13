import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import { findPeopleNames } from "../identity/index.ts";
import { listActiveMemberIds, listCallUtterances } from "../rooms/index.ts";
import { starterOf } from "./call-view.ts";
import { findCall, findCallNotes, saveCallNotes } from "./calls.repo.ts";

/** The most lines sent to the notes writer: the end of a very long call matters most, and the rest still has its page. */
const MOST_LINES = 1500;

/**
 * #1043: the notes of a call that ended (summary, decisions, tasks with owner and deadline, open questions), written
 * once from its transcript and kept on the call for its page in Meetings. A call with no line, or no writer
 * configured, has none; a writer that fails leaves the call without notes, and the agent's summary in the Room stands.
 */
export async function writeCallNotes(
  deps: Pick<Deps, "db" | "logger" | "calls">,
  input: { workspaceId: string; callId: string },
): Promise<{ status: "written" | "already" | "skipped" }> {
  const scope: WorkspaceScope = { workspaceId: input.workspaceId };
  const writer = deps.calls?.notesWriter;
  const found = await findCall(deps.db, scope, input.callId);
  if (writer === undefined || found?.state !== "ended") return { status: "skipped" };
  if ((await findCallNotes(deps.db, scope, found.id)) !== null) return { status: "already" };
  const auth = await starterOf(deps.db, scope, found);
  if (auth === null) return { status: "skipped" };
  const utterances = await listCallUtterances(deps.db, auth, found.roomId, found.id);
  if (utterances.length === 0) return { status: "skipped" };
  const memberIds = await listActiveMemberIds(deps.db, auth, found.roomId);
  const names = await findPeopleNames(deps.db, auth, memberIds);
  const speakers = utterances.map((line) => line.payload.speaker.name);
  const ids = { callId: toPublicId("call", found.id) };
  try {
    const notes = await writer.write(
      {
        lines: utterances
          .slice(-MOST_LINES)
          .map((line) => ({ speaker: line.payload.speaker.name, text: line.payload.text })),
        people: [...new Set([...names.values(), ...speakers])],
      },
      { signal: AbortSignal.timeout(90_000) },
    );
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
