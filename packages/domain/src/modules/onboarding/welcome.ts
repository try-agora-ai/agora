import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import { findAgentSummaries } from "../agents/index.ts";
import {
  addRoomMember,
  findLastAgentEntrySeq,
  findRoomWelcomeFacts,
  joinRoom,
  type RoomEvent,
} from "../rooms/index.ts";
import { queueWelcomeRun, type WelcomeOutcome } from "../runs/index.ts";
import { findTeamTemplate } from "./team-templates.ts";

export type WelcomeDeps = Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher" | "billing">;

/**
 * #1411 (ADR-0171): the first task of the team's template for its lead agent, by the template agent it was written for;
 * the template's first task when the lead is not one of the template's (an agent an admin put in the Room).
 */
function firstTaskFor(teamTemplate: string, leadTemplateAgent: string | null): string | null {
  const template = findTeamTemplate(teamTemplate);
  if (!template) return null;
  const key = leadTemplateAgent?.startsWith(`${template.id}.`) ? leadTemplateAgent.slice(template.id.length + 1) : null;
  const task = template.firstTasks.find((one) => one.agentKey === key) ?? template.firstTasks[0];
  return task?.text ?? null;
}

/**
 * #1411 (ADR-0171): the lead agent of a team Room welcomes `userId`, who entered it at `triggerSeq`, once per Room and
 * person: the Room is a team's, not archived, with "Welcome new members" on, and its lead is active and in it. Read here
 * to choose the first task, and decided again under the Room's lock with the credits (`queueWelcomeRun`). Any other
 * Room, or a person already welcomed, gets nothing, and the entry stands either way. `room welcome` counts each outcome;
 * nothing of a name nor of the text (ADR-0014).
 */
async function welcomeToTeamRoom(
  deps: WelcomeDeps,
  scope: WorkspaceScope,
  input: { roomId: string; userId: string; triggerSeq: number },
): Promise<WelcomeOutcome> {
  const outcome = await welcomeOutcome(deps, scope, input);
  deps.logger.info("room welcome", {
    roomId: toPublicId("room", input.roomId),
    userId: toPublicId("user", input.userId),
    outcome,
  });
  return outcome;
}

async function welcomeOutcome(
  deps: WelcomeDeps,
  scope: WorkspaceScope,
  input: { roomId: string; userId: string; triggerSeq: number },
): Promise<WelcomeOutcome> {
  const facts = await findRoomWelcomeFacts(deps.db, scope, input.roomId);
  if (facts === undefined || facts.kind !== "room" || facts.teamTemplate === null) return "not_a_team_room";
  if (facts.archived) return "room_archived";
  if (!facts.welcomeNewMembers) return "switched_off";
  if (facts.leadAgentId === null) return "no_lead";
  const reader: AuthContext = { ...scope, userId: input.userId, role: "member" };
  const lead = (await findAgentSummaries(deps.db, reader, [facts.leadAgentId])).get(facts.leadAgentId);
  // An agent archived in the catalog stays in the Room but answers no one (#16).
  if (!lead || lead.archived) return "no_lead";
  return queueWelcomeRun(deps, scope, {
    ...input,
    agentId: facts.leadAgentId,
    firstTask: firstTaskFor(facts.teamTemplate, lead.templateAgent),
  });
}

/**
 * #1411 (ADR-0171): the welcome of whoever the stored entry names: a resend answers the event first written, whatever
 * its body says now, so the person greeted and the trigger always come from the same `member.added`.
 */
async function welcomeEntry(deps: WelcomeDeps, auth: AuthContext, roomId: string, event: RoomEvent) {
  if (event.type !== "member.added") throw new Error("An entry into a Room answered another event");
  await welcomeToTeamRoom(deps, auth, { roomId, userId: event.payload.userId, triggerSeq: event.seq });
}

/**
 * #1411 (ADR-0171): an admin adds a person to a Room (`addRoomMember`), and, once the entry is committed, the team's
 * lead welcomes them if the Room is a team's. A resend of the same entry tries the welcome again, for a welcome lost
 * after the entry committed; the mark keeps it to one.
 */
export async function addRoomMemberAndWelcome(
  deps: WelcomeDeps & Parameters<typeof addRoomMember>[0],
  auth: AuthContext,
  input: Parameters<typeof addRoomMember>[2],
  entry: Parameters<typeof addRoomMember>[3],
): ReturnType<typeof addRoomMember> {
  const added = await addRoomMember(deps, auth, input, entry);
  if (added.ok) await welcomeEntry(deps, auth, input.roomId, added.value.event);
  return added;
}

/** #1411 (ADR-0171): an Owner joins a Room themself (`joinRoom`), and is welcomed as `addRoomMemberAndWelcome` does. */
export async function joinRoomAndWelcome(
  deps: WelcomeDeps & Parameters<typeof joinRoom>[0],
  auth: AuthContext,
  input: Parameters<typeof joinRoom>[2],
  entry: Parameters<typeof joinRoom>[3],
): ReturnType<typeof joinRoom> {
  const joined = await joinRoom(deps, auth, input, entry);
  if (joined.ok) await welcomeEntry(deps, auth, input.roomId, joined.value.event);
  return joined;
}

/**
 * #1411 (ADR-0171): whoever created a team Room is welcomed by its lead, with the lead's latest entry into the Room as
 * the trigger. Applying the template again tries it again, for a welcome lost after the Room was written; the mark
 * keeps it to one, and only the Room's creator is welcomed this way (anyone else, by their own entry).
 */
export async function welcomeTeamRoomCreator(
  deps: WelcomeDeps,
  auth: AuthContext,
  roomId: string,
): Promise<WelcomeOutcome | undefined> {
  const facts = await findRoomWelcomeFacts(deps.db, auth, roomId);
  if (facts?.createdBy !== auth.userId || facts.leadAgentId === null) return undefined;
  const triggerSeq = await findLastAgentEntrySeq(deps.db, auth, roomId, facts.leadAgentId);
  if (triggerSeq === undefined) return undefined;
  return welcomeToTeamRoom(deps, auth, { roomId, userId: auth.userId, triggerSeq });
}
