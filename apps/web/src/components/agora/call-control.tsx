import type { MeetingPlatform } from "@agora/contracts";
import { Phone, Video } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import type { CallAudioParticipant } from "@/lib/call-audio.ts";
import { MEETING_PLATFORM_NAME } from "@/lib/meeting-platform.ts";
import { Avatar } from "./avatar.tsx";
import type { CallStripPerson } from "./call-strip.tsx";

/**
 * What the Room's call control shows: the ways to start a call while none goes on (each one only for who may use it),
 * the Room's own call while it goes on, or an external meeting the Room's agents are in.
 */
export type CallControlState =
  | { kind: "idle"; canStart: boolean; canBring: boolean; onStart: () => void; onBring: () => void }
  | {
      kind: "room";
      /** Where this tab's person is: out (or failed, to try again), asking to join, or in the call. */
      presence: "out" | "joining" | "in";
      /**
       * Who is in the call now: for whoever is in it, every person and agent connected; for whoever is out, the agents
       * the API says are in it, as the people are known only from inside.
       */
      who: CallStripPerson[];
      onJoin: () => void;
      /** Takes the focus to the call's band, where its controls are. */
      onShow: () => void;
    }
  /** `who`: the agents in the external meeting now. */
  | { kind: "meeting"; platform: MeetingPlatform; who: CallStripPerson[]; onShow: () => void };

/** "Scout", "Scout and Ledger", "Scout, Ledger and Muse". */
function namesOf(who: CallStripPerson[]) {
  const names = who.map((each) => each.name);
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The faces of who is in the call, at most three. */
function Faces({ who }: { who: CallStripPerson[] }) {
  if (who.length === 0) return null;
  return (
    <span aria-hidden className="flex -space-x-1.5">
      {who.slice(0, 3).map((each, index) =>
        each.kind === "agent" ? (
          <Avatar
            key={each.agentId}
            kind="agent"
            name={each.name}
            agentId={each.agentId}
            className="size-5 ring-2 ring-background"
          />
        ) : (
          <Avatar
            // A person has no id here; two people of the same name keep their place.
            key={`${each.name}-${index}`}
            kind="person"
            name={each.name}
            photo={each.photo ?? undefined}
            className="size-5 ring-2 ring-background"
          />
        ),
      )}
    </span>
  );
}

/** The mark of a call going on. */
function LiveDot() {
  return <span aria-hidden className="size-2 shrink-0 rounded-full bg-primary motion-safe:animate-pulse" />;
}

/**
 * #1294: the Room header's one call control. While no call goes on, "Call" opens the two ways to start one, inside the
 * Room or by bringing an agent to an external meeting; while one does, it shows it live, with who is in it now, and is
 * Join call for whoever is out. Whoever is in it is taken to the band, which keeps the call's controls.
 */
export function CallControl({ state }: { state: CallControlState }) {
  if (state.kind === "idle")
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="shrink-0 text-foreground hover:text-foreground">
            <Phone aria-hidden />
            Call
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max">
          {state.canStart && (
            <DropdownMenuItem onSelect={state.onStart}>
              <Phone aria-hidden />
              Start a call in this Room
            </DropdownMenuItem>
          )}
          {state.canBring && (
            <DropdownMenuItem onSelect={state.onBring}>
              <Video aria-hidden />
              Bring an agent to a meeting
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );

  const who = namesOf(state.who);
  if (state.kind === "meeting")
    return (
      <Button
        variant="outline"
        size="sm"
        title={who === "" ? "Call in progress" : `${who} ${state.who.length === 1 ? "is" : "are"} in the call`}
        onClick={state.onShow}
        className="shrink-0"
      >
        <LiveDot />
        <Video aria-hidden />
        {`Call in ${MEETING_PLATFORM_NAME[state.platform]}`}
        <Faces who={state.who} />
      </Button>
    );

  const title = who === "" ? "Call in progress" : `Call in progress with ${who}`;
  if (state.presence === "in")
    return (
      <Button variant="outline" size="sm" title={title} onClick={state.onShow} className="shrink-0">
        <LiveDot />
        In call
        <Faces who={state.who} />
      </Button>
    );
  const joining = state.presence === "joining";
  return (
    <Button size="sm" title={title} disabled={joining} onClick={state.onJoin} className="shrink-0">
      {joining ? <Spinner aria-hidden="true" /> : <Phone aria-hidden />}
      {joining ? "Joining call…" : "Join call"}
      <Faces who={state.who} />
    </Button>
  );
}

/**
 * #1294: tells the Room who is connected to its call, from inside the call's audio, so the header shows them. Only a
 * change of who is in it is told, not of who speaks or is muted; leaving the call tells nobody.
 */
export function CallPeopleReport({
  participants,
  onChange,
}: {
  participants: CallAudioParticipant[];
  onChange: (participants: CallAudioParticipant[]) => void;
}) {
  const latest = useRef(participants);
  latest.current = participants;
  const who = participants.map((participant) => participant.identity).join(" ");
  useEffect(() => {
    void who;
    onChange(latest.current);
  }, [who, onChange]);
  useEffect(() => () => onChange([]), [onChange]);
  return null;
}
