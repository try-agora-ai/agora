import type { MeetingPlatform, MeetingState } from "@agora/contracts";
import { Mic, MicOff, Phone, PhoneOff, RotateCw, Video, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { CallAudioParticipant, CallAudioSession } from "@/lib/call-audio.ts";
import { MEETING_PLATFORM_NAME } from "@/lib/meeting-platform.ts";
import { cn } from "@/lib/utils.ts";
import { Avatar, type PersonPhoto } from "./avatar.tsx";

/** Who a participant of the call is, as the Room knows them: a person with their photo, or an agent with its face. */
export type CallStripPerson =
  | { kind: "person"; name: string; photo: PersonPhoto | null }
  | { kind: "agent"; name: string; agentId: string };

/** Where this tab's person is in the Room's call. */
export type CallPresence =
  | { kind: "out" }
  /** The join token is being asked for. */
  | { kind: "joining" }
  | { kind: "failed"; message: string }
  | { kind: "in"; session: CallAudioSession };

/**
 * #1244 (ADR-0143): a call in an external meeting: its platform, the agents brought to it and where the meeting gateway
 * is in it (null while it has not answered, shown as joining).
 */
export type CallStripMeeting = { platform: MeetingPlatform; state: MeetingState | null; agentNames: string[] };

type Props = {
  presence: CallPresence;
  /** #1244: set for a call in an external meeting, which the band shows instead of the Room's audio. */
  meeting?: CallStripMeeting | undefined;
  /** #1244: brings the same agents to the same meeting again, after it refused them or they went out. */
  onRetry?: (() => void) | undefined;
  retrying?: boolean | undefined;
  whoIs: (participant: CallAudioParticipant) => CallStripPerson;
  /** Whoever may end it: a Room admin or who started it; the API decides. */
  canEnd: boolean;
  ending: boolean;
  endError: string | null;
  onLeave: () => void;
  onEnd: () => void;
};

/** #1294: the band's id, where the header's call control takes whoever is in the call, to its controls. */
export const CALL_BAND_ID = "room-call";

const MICROPHONE_PROBLEM = {
  blocked: "Your browser blocked the microphone. Allow it in the site settings to talk; you can still listen.",
  unavailable:
    "No microphone could be used. Check that one is connected and not in use by another app; you can still listen.",
} as const;

/** "Scout", "Scout and Ledger", "Scout, Ledger and Muse". */
function namesOf(names: string[]) {
  if (names.length <= 1) return names[0] ?? "The agent";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** What the band says in each state of the meeting: where the agents are, and what the person can do about it. */
function meetingText({ platform, state, agentNames }: CallStripMeeting) {
  const who = namesOf(agentNames);
  const one = agentNames.length <= 1;
  const where = MEETING_PLATFORM_NAME[platform];
  switch (state) {
    case null:
    case "joining":
      return { title: `${who} ${one ? "is" : "are"} joining the ${where} meeting…`, hint: null };
    case "lobby":
      return {
        title: `Waiting for the host to let ${who} in`,
        hint: `Ask the meeting's host to admit ${who} in ${where}.`,
      };
    case "in_call":
      return {
        title: `${who} ${one ? "is" : "are"} in the ${where} meeting`,
        hint: "The conversation happens in the meeting; what is said comes to this Room.",
      };
    case "denied":
      return {
        title: `${where} did not let ${who} in`,
        hint: `Ask the host to admit ${who} when ${one ? "it asks" : "they ask"} to join, then try again.`,
      };
    case "left":
      return { title: `${who} left the ${where} meeting`, hint: "Try again to bring them back to it." };
    case "failed":
      return { title: `${who} couldn't stay in the ${where} meeting`, hint: "Try again in a moment." };
    default:
      throw new Error(`Unknown meeting state: ${JSON.stringify(state satisfies never)}`);
  }
}

/** Whether the gateway is out of the meeting for good: the call stays until someone tries again or ends it. */
const MEETING_OVER = new Set<MeetingState | null>(["denied", "left", "failed"]);

/**
 * #1244 (ADR-0143): the band of a call in an external meeting: where the agents are in it, what to do about it, and
 * Remove from meeting. No Join call: the meeting is where the conversation happens, and the Room shows its text.
 */
function MeetingStrip({
  meeting,
  canEnd,
  ending,
  endError,
  onEnd,
  onRetry,
  retrying,
}: {
  meeting: CallStripMeeting;
  canEnd: boolean;
  ending: boolean;
  endError: string | null;
  onEnd: () => void;
  onRetry: (() => void) | undefined;
  retrying: boolean;
}) {
  const { title, hint } = meetingText(meeting);
  const over = MEETING_OVER.has(meeting.state);
  const waiting = !over && meeting.state !== "in_call";
  return (
    <section
      id={CALL_BAND_ID}
      tabIndex={-1}
      aria-label="Call"
      className="flex flex-col gap-2 rounded-lg border border-border bg-accent/40 px-3 py-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="flex items-center gap-1.5 text-13 leading-5 font-medium">
          {waiting ? <Spinner aria-hidden="true" /> : <Video aria-hidden className="size-3.5 shrink-0" />}
          {title}
        </p>
        {canEnd && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {over && onRetry !== undefined && (
              <Button type="button" size="sm" onClick={onRetry} disabled={retrying || ending}>
                {retrying ? <Spinner aria-hidden="true" /> : <RotateCw aria-hidden />}
                Try again
              </Button>
            )}
            <Button type="button" variant="outline" size="sm" onClick={onEnd} disabled={ending || retrying}>
              {ending && <Spinner aria-hidden="true" />}
              {over ? "End call" : "Remove from meeting"}
            </Button>
          </div>
        )}
      </div>
      {hint !== null && (
        <p className={cn("text-13 leading-5", over ? "text-destructive" : "text-muted-foreground")}>
          {hint}
          {over && !canEnd && " Whoever brought them, or an admin of the Room, can try again."}
        </p>
      )}
      {endError !== null && (
        <p role="alert" className="text-13 leading-5 text-destructive">
          {endError}
        </p>
      )}
    </section>
  );
}

function Participant({ participant, person }: { participant: CallAudioParticipant; person: CallStripPerson }) {
  return (
    <li data-speaking={participant.speaking} className="flex h-8 items-center gap-1.5 rounded-full bg-secondary pr-2.5">
      {person.kind === "agent" ? (
        <Avatar
          kind="agent"
          name={person.name}
          agentId={person.agentId}
          className={cn("size-8", participant.speaking && "ring-2 ring-primary")}
        />
      ) : (
        <Avatar
          kind="person"
          name={person.name}
          photo={person.photo ?? undefined}
          className={cn("size-8", participant.speaking && "ring-2 ring-primary")}
        />
      )}
      <span className="truncate text-xs leading-normal font-medium">
        {person.name}
        {participant.self && " (you)"}
      </span>
      {participant.speaking && <span className="text-xs leading-normal text-primary">Speaking</span>}
      {participant.muted && (
        <span className="flex items-center text-muted-foreground">
          <MicOff aria-hidden className="size-3.5" />
          <span className="sr-only">Muted</span>
        </span>
      )}
    </li>
  );
}

/**
 * #1215 (ADR-0138): the band above the conversation while the Room is in a call (#1294: Join call is the header's); for
 * whoever is in, each person and agent with their face, who is speaking and who is muted, the person's own microphone
 * and Leave. Voice only.
 */
export function CallStrip({
  presence,
  meeting,
  onRetry,
  retrying = false,
  whoIs,
  canEnd,
  ending,
  endError,
  onLeave,
  onEnd,
}: Props) {
  if (meeting !== undefined)
    return (
      <MeetingStrip
        meeting={meeting}
        canEnd={canEnd}
        ending={ending}
        endError={endError}
        onEnd={onEnd}
        onRetry={onRetry}
        retrying={retrying}
      />
    );
  const session = presence.kind === "in" ? presence.session : null;
  const joining = presence.kind === "joining" || session?.status === "connecting";
  const inCall = session !== null && session.status === "connected";
  const microphone = session?.microphone;
  return (
    <section
      id={CALL_BAND_ID}
      tabIndex={-1}
      aria-label="Call"
      className="flex flex-col gap-2 rounded-lg border border-border bg-accent/40 px-3 py-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-center gap-1.5 text-13 leading-5 font-medium">
          {joining ? <Spinner aria-hidden="true" /> : <Phone aria-hidden className="size-3.5 shrink-0" />}
          {joining ? "Joining the call…" : inCall ? "In the call" : "Call in progress"}
        </p>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {inCall && session.audioBlocked && (
            <Button type="button" variant="outline" size="sm" onClick={session.startAudio}>
              <Volume2 aria-hidden />
              Turn on sound
            </Button>
          )}
          {inCall && (microphone === "on" || microphone === "muted") && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-pressed={microphone === "muted"}
              onClick={() => session.setMuted(microphone === "on")}
            >
              {microphone === "muted" ? <MicOff aria-hidden /> : <Mic aria-hidden />}
              {microphone === "muted" ? "Unmute" : "Mute"}
            </Button>
          )}
          {(presence.kind === "joining" || presence.kind === "in") && (
            <Button type="button" variant="outline" size="sm" onClick={onLeave}>
              <PhoneOff aria-hidden />
              Leave
            </Button>
          )}
          {canEnd && (
            <Button type="button" variant="outline" size="sm" onClick={onEnd} disabled={ending}>
              {ending && <Spinner aria-hidden="true" />}
              End call
            </Button>
          )}
        </div>
      </div>
      {inCall && (
        <ul aria-label="People in the call" className="flex flex-wrap gap-1.5">
          {session.participants.map((participant) => (
            <Participant key={participant.identity} participant={participant} person={whoIs(participant)} />
          ))}
        </ul>
      )}
      {inCall && (microphone === "blocked" || microphone === "unavailable") && (
        <p role="status" className="text-13 leading-5 text-muted-foreground">
          {MICROPHONE_PROBLEM[microphone]}
        </p>
      )}
      {presence.kind === "failed" && (
        <p role="alert" className="text-13 leading-5 text-destructive">
          {presence.message}
        </p>
      )}
      {endError !== null && (
        <p role="alert" className="text-13 leading-5 text-destructive">
          {endError}
        </p>
      )}
    </section>
  );
}
