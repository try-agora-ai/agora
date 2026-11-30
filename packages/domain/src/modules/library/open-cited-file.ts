import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findEventBySeq, openRoomForReading, type RoomNotFound } from "../rooms/index.ts";
import { mayTalkToAgent } from "./agent-talk.ts";

type OpenCitedFileError = RoomNotFound | { code: "citation_not_found" };

/**
 * #250, item 5: the file sent that citation `number` of the message at `seq` points at, as an address that downloads
 * it for a few minutes, asked of the Connectors. Only who reads the Room opens it, as they read its log: a member, or
 * an Owner, whose opening is recorded (#21); and only a file that a reply of this Room cites.
 */
export async function openCitedFile(
  deps: Pick<Deps, "db" | "clock" | "logger" | "ownerOpeningWindowMs" | "librarySources">,
  auth: AuthContext,
  input: { roomId: string; seq: number; number: number },
): Promise<Result<{ url: string }, OpenCitedFileError>> {
  // ADR-0169: a conversation with an agent, while its owner talks to the agent.
  const access = await openRoomForReading({ ...deps, conversationTalk: mayTalkToAgent }, auth, input.roomId);
  if (!access.ok) return access;
  const event = await findEventBySeq(deps.db, auth, input.roomId, input.seq);
  const citation =
    event?.type === "message.posted" ? event.payload.citations?.find((c) => c.number === input.number) : undefined;
  if (citation?.sourceKind !== "file" || citation.fileId === null) return err({ code: "citation_not_found" });
  const url = await deps.librarySources.fileUrl(auth.workspaceId, citation.fileId);
  // The file is gone from the Connectors since it was cited.
  if (url === undefined) return err({ code: "citation_not_found" });
  return ok({ url });
}
