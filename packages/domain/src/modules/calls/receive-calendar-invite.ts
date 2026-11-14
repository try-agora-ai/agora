import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { dangerouslyFindAgentsByIdSuffix } from "../agents/index.ts";
import { findActiveRole, listMemberRecords } from "../identity/index.ts";
import { entryAccess, withAgentLibrary } from "../library/index.ts";
import { addRoomAgent, addRoomMember, createRoom } from "../rooms/index.ts";
import { type CalendarInvite, readCalendarInvite } from "./calendar-invite.ts";
import { findCall, findCallInvite, listCallAgents, saveCallInvite } from "./calls.repo.ts";
import { endCallForInvite } from "./end-call.ts";
import { readInviteAddress, slugOf } from "./invite-address.ts";
import { startCall } from "./start-call.ts";

type InviteDeps = Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls" | "runLauncher" | "mailer">;

export type InviteOutcome =
  | { status: "scheduled"; roomId: string; callId: string }
  | { status: "cancelled" }
  | { status: "unchanged" }
  | {
      status: "refused";
      reason:
        | "not_an_agent"
        | "unreadable"
        | "sender_not_organizer"
        | "organizer_not_in_workspace"
        | "recurring"
        | "no_meeting_link"
        | "in_the_past"
        | "not_scheduled";
    };

/** A bot joins a little before the time: the waiting room takes a moment, and the organizer admits it. */
const JOIN_EARLY_MS = 60_000;
/** An event that started longer ago than this is not joined. */
const LATE_MS = 2 * 3_600_000;

/** The start of the name of a Room made for an invite; what follows it is the event's title, as the run reads it. */
export const MEETING_ROOM_PREFIX = "Meeting · ";

const roomNameOf = (title: string) => `${MEETING_ROOM_PREFIX}${title || "Untitled"}`.slice(0, 80);

/**
 * #1043 (F8): an agent invited to a Google Calendar event by email. The address names the agent; the organizer, who
 * must be a person of the agent's workspace, becomes the requester of everything the call does. The first version of
 * the event creates a Room for the meeting (the organizer its admin, the invitees of the workspace its members, the
 * agent in it) and schedules the bot to join at the event's time; a later version moves the bot; a cancellation ends
 * the call. Anything else is refused, and the organizer is told by email when there is one.
 */
export async function receiveCalendarInvite(
  deps: InviteDeps,
  input: { to: string[]; from: string | null; ics: string; domain: string },
): Promise<InviteOutcome> {
  const address = input.to.map((to) => readInviteAddress(to, input.domain)).find((found) => found !== null);
  const candidates = address ? await dangerouslyFindAgentsByIdSuffix(deps.db, address.suffix) : [];
  const agent = candidates.find((one) => slugOf(one.name) === address?.slug);
  if (agent === undefined) return { status: "refused", reason: "not_an_agent" };
  const scope: WorkspaceScope = { workspaceId: agent.workspaceId };
  const ids = { agentId: toPublicId("agent", agent.id) };

  const invite = readCalendarInvite(input.ics);
  if (invite === null) return refuse(deps, null, agent.name, "unreadable");
  // The .ics is the sender's text: its ORGANIZER counts only when it is who sent the email, whose domain the email
  // worker checked (SPF, DKIM). Anyone else could name a member as organizer and bring the agent to their meeting.
  const sender = input.from?.trim().toLowerCase() ?? null;
  const organizerEmail = invite.organizerEmail ?? sender;
  if (sender === null || organizerEmail !== sender) return refuse(deps, null, agent.name, "sender_not_organizer");
  const people = await listMemberRecords(deps.db, scope);
  const organizer = people.find((person) => person.email.toLowerCase() === organizerEmail);
  // No email back to someone outside the workspace: it would answer whoever forged the sender.
  if (organizer === undefined) return refuse(deps, null, agent.name, "organizer_not_in_workspace");
  const probe: AuthContext = { ...scope, userId: organizer.userId, role: "member" };
  const role = await findActiveRole(deps.db, probe, organizer.userId);
  if (role === null) return refuse(deps, null, agent.name, "organizer_not_in_workspace");
  const auth: AuthContext = { ...scope, userId: organizer.userId, role };

  // The same email delivered twice at once (Email Routing retries) takes this version of the event once.
  const now0 = deps.clock.now().getTime();
  const lockKey = `call-invite:${agent.id}:${invite.uid}:${invite.sequence}:${invite.method}`;
  if (!(await deps.redis.addToExpiringSet(lockKey, "1", now0 + 600_000, 600_000))) return { status: "unchanged" };
  try {
    return await takeInvite(deps, { agent, scope, ids, invite, organizerEmail, people, auth });
  } catch (error) {
    // A failure part way (the database, the meeting bot) lets Email Routing's retry take this version again.
    await deps.redis.removeFromExpiringSet(lockKey, "1");
    throw error;
  }
}

async function takeInvite(
  deps: InviteDeps,
  context: {
    agent: { id: string; name: string };
    scope: WorkspaceScope;
    ids: { agentId: string };
    invite: CalendarInvite;
    organizerEmail: string;
    people: Array<{ userId: string; email: string }>;
    auth: AuthContext;
  },
): Promise<InviteOutcome> {
  const { agent, scope, ids, invite, organizerEmail, people, auth } = context;
  if (invite.recurring) return refuse(deps, organizerEmail, agent.name, "recurring");
  const known = await findCallInvite(deps.db, scope, agent.id, invite.uid);
  if (invite.method === "cancel") {
    if (known?.callId) await endCallForInvite(deps, scope, known.callId);
    if (known)
      await saveCallInvite(deps.db, scope, {
        ...known,
        agentId: agent.id,
        sequence: invite.sequence,
        callId: null,
        createdAt: deps.clock.now(),
      });
    deps.logger.info("call invite cancelled", ids);
    return { status: "cancelled" };
  }
  if (invite.meetingUrl === null) return refuse(deps, organizerEmail, agent.name, "no_meeting_link");
  const now = deps.clock.now();
  if (invite.startsAt.getTime() < now.getTime() - LATE_MS)
    return refuse(deps, organizerEmail, agent.name, "in_the_past");
  if (known?.callId) {
    const previous = await findCall(deps.db, scope, known.callId);
    const moved = known.startsAt.getTime() !== invite.startsAt.getTime() || previous?.meetingUrl !== invite.meetingUrl;
    const inCall = (await listCallAgents(deps.db, scope, known.callId)).some((one) => one.state === "in_call");
    // Only a new time or a new link moves the bot, and never one already in the meeting: an edit of the title or of
    // the guests changes nothing, and a meeting that already ended is not joined again.
    if (!moved || inCall || (previous?.state === "ended" && invite.startsAt.getTime() <= now.getTime())) {
      await saveCallInvite(deps.db, scope, { ...known, agentId: agent.id, sequence: invite.sequence, createdAt: now });
      return { status: "unchanged" };
    }
    await endCallForInvite(deps, scope, known.callId);
  }

  const roomId =
    known?.roomId ?? (await meetingRoom(deps, auth, agent.id, invite.title, invite.attendeeEmails, people));
  if (roomId === null) return refuse(deps, organizerEmail, agent.name, "not_scheduled");
  const joinAt = new Date(Math.max(now.getTime(), invite.startsAt.getTime() - JOIN_EARLY_MS));
  const started = await startCall(deps, auth, {
    roomId,
    meetingUrl: invite.meetingUrl,
    agentIds: [agent.id],
    eventId: uuidv7(now),
    ...(joinAt.getTime() > now.getTime() + 5_000 ? { joinAt } : {}),
  });
  if (!started.ok) {
    deps.logger.warn("call invite not scheduled", { ...ids, code: started.error.code });
    return refuse(deps, organizerEmail, agent.name, "not_scheduled");
  }
  await saveCallInvite(deps.db, scope, {
    id: known?.id ?? uuidv7(now),
    agentId: agent.id,
    uid: invite.uid,
    sequence: invite.sequence,
    roomId,
    callId: started.value.callId,
    startsAt: invite.startsAt,
    createdAt: now,
  });
  deps.logger.info("call invite scheduled", {
    ...ids,
    callId: toPublicId("call", started.value.callId),
    joinAt: joinAt.toISOString(),
  });
  return { status: "scheduled", roomId, callId: started.value.callId };
}

/** The meeting's Room: made by the organizer, so they are its admin, with the agent and the invitees of the workspace. */
async function meetingRoom(
  deps: InviteDeps,
  auth: AuthContext,
  agentId: string,
  title: string,
  attendees: string[],
  people: Array<{ userId: string; email: string }>,
): Promise<string | null> {
  const created = await createRoom(deps, auth, { name: roomNameOf(title) });
  if (!created.ok) return null;
  const roomId = created.value.id;
  const now = deps.clock.now();
  const added = await addRoomAgent(withAgentLibrary(deps), auth, { roomId, eventId: uuidv7(now), agentId });
  if (!added.ok) return null;
  const invited = new Set(attendees);
  for (const person of people) {
    if (person.userId === auth.userId || !invited.has(person.email.toLowerCase())) continue;
    // A person the Room's requirements leave out is simply not added; the meeting goes on without them in the Room.
    await addRoomMember(deps, auth, { roomId, eventId: uuidv7(now), userId: person.userId }, entryAccess);
  }
  return roomId;
}

const REFUSALS: Record<Exclude<InviteOutcome, { status: "scheduled" | "cancelled" | "unchanged" }>["reason"], string> =
  {
    not_an_agent: "",
    unreadable: "the invite could not be read",
    sender_not_organizer: "",
    recurring: "recurring meetings are not supported yet; invite it to a single event",
    organizer_not_in_workspace: "only people of its Ágora workspace can invite it",
    no_meeting_link: "the event has no Google Meet link",
    in_the_past: "the event is over",
    not_scheduled: "it could not be scheduled; try adding it to the call from the Room",
  };

async function refuse(
  deps: InviteDeps,
  to: string | null,
  agentName: string,
  reason: Exclude<InviteOutcome, { status: "scheduled" | "cancelled" | "unchanged" }>["reason"],
): Promise<InviteOutcome> {
  deps.logger.info("call invite refused", { reason });
  if (to !== null && reason !== "not_an_agent") {
    await deps.mailer.send({
      kind: "call_invite_refused",
      to,
      subject: `${agentName} can't join this meeting`,
      text: `${agentName} can't join this meeting: ${REFUSALS[reason]}.`,
    });
  }
  return { status: "refused", reason };
}
