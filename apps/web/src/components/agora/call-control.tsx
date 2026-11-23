import type { MeetingPlatform } from "@agora/contracts";
import { Phone, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { MEETING_PLATFORM_NAME } from "@/lib/meeting-platform.ts";
import { Avatar } from "./avatar.tsx";

type CallAgent = { agentId: string; name: string };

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
      agents: CallAgent[];
      onJoin: () => void;
      /** Takes the focus to the call's band, where its controls are. */
      onShow: () => void;
    }
  | { kind: "meeting"; platform: MeetingPlatform; agents: CallAgent[]; onShow: () => void };

/** "Scout", "Scout and Ledger", "Scout, Ledger and Muse". */
function namesOf(agents: CallAgent[]) {
  const names = agents.map((agent) => agent.name);
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The faces of the agents in the call, at most three, as who is in it before the person joins. */
function Faces({ agents }: { agents: CallAgent[] }) {
  if (agents.length === 0) return null;
  return (
    <span aria-hidden className="flex -space-x-1.5">
      {agents.slice(0, 3).map((agent) => (
        <Avatar
          key={agent.agentId}
          kind="agent"
          name={agent.name}
          agentId={agent.agentId}
          className="size-5 ring-2 ring-background"
        />
      ))}
    </span>
  );
}

/** The mark of a call going on. */
function LiveDot() {
  return <span aria-hidden className="size-2 shrink-0 rounded-full bg-primary motion-safe:animate-pulse" />;
}

/**
 * #1294: the Room header's one call control. While no call goes on, "Call" opens the two ways to start one, inside the
 * Room or by bringing an agent to an external meeting; while one does, it shows it live, with who of the agents is in
 * it, and is Join call for whoever is out. Whoever is in it is taken to the band, which keeps the call's controls.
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

  const who = namesOf(state.agents);
  if (state.kind === "meeting")
    return (
      <Button
        variant="outline"
        size="sm"
        title={who === "" ? "Call in progress" : `${who} ${state.agents.length === 1 ? "is" : "are"} in the call`}
        onClick={state.onShow}
        className="shrink-0"
      >
        <LiveDot />
        <Video aria-hidden />
        {`Call in ${MEETING_PLATFORM_NAME[state.platform]}`}
        <Faces agents={state.agents} />
      </Button>
    );

  const title = who === "" ? "Call in progress" : `Call in progress with ${who}`;
  if (state.presence === "in")
    return (
      <Button variant="outline" size="sm" title={title} onClick={state.onShow} className="shrink-0">
        <LiveDot />
        In call
        <Faces agents={state.agents} />
      </Button>
    );
  const joining = state.presence === "joining";
  return (
    <Button size="sm" title={title} disabled={joining} onClick={state.onJoin} className="shrink-0">
      {joining ? <Spinner aria-hidden="true" /> : <Phone aria-hidden />}
      {joining ? "Joining call…" : "Join call"}
      <Faces agents={state.agents} />
    </Button>
  );
}
