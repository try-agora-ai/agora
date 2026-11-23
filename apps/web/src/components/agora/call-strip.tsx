import { Mic, MicOff, Phone, PhoneOff, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { CallAudioParticipant, CallAudioSession } from "@/lib/call-audio.ts";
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

type Props = {
  presence: CallPresence;
  whoIs: (participant: CallAudioParticipant) => CallStripPerson;
  /** Whoever may end it: a Room admin or who started it; the API decides. */
  canEnd: boolean;
  ending: boolean;
  endError: string | null;
  onJoin: () => void;
  onLeave: () => void;
  onEnd: () => void;
};

const MICROPHONE_PROBLEM = {
  blocked: "Your browser blocked the microphone. Allow it in the site settings to talk; you can still listen.",
  unavailable:
    "No microphone could be used. Check that one is connected and not in use by another app; you can still listen.",
} as const;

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
 * #1215 (ADR-0138): the band above the conversation while the Room is in a call: Join call for whoever is out; for
 * whoever is in, each person and agent with their face, who is speaking and who is muted, the person's own microphone
 * and Leave. Voice only.
 */
export function CallStrip({ presence, whoIs, canEnd, ending, endError, onJoin, onLeave, onEnd }: Props) {
  const session = presence.kind === "in" ? presence.session : null;
  const joining = presence.kind === "joining" || session?.status === "connecting";
  const inCall = session !== null && session.status === "connected";
  const microphone = session?.microphone;
  return (
    <section aria-label="Call" className="flex flex-col gap-2 rounded-lg border border-border bg-accent/40 px-3 py-2">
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
          {(presence.kind === "out" || presence.kind === "failed") && (
            <Button type="button" size="sm" onClick={onJoin}>
              <Phone aria-hidden />
              Join call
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
