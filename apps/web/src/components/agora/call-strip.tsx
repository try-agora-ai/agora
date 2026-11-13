import type { CallResponse } from "@agora/contracts";
import { Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatTime } from "@/lib/date-format.ts";
import { cn } from "@/lib/utils.ts";

type CallAgent = CallResponse["agents"][number];

/** #1043: what each agent is doing in the call, as the person reads it. */
export function agentCallText(agent: CallAgent, now: Date): string {
  switch (agent.state) {
    case "joining":
      return "Joining…";
    case "waiting_room":
      return "Waiting to be admitted";
    case "left":
      return "Left";
    case "failed":
      return "Couldn't join";
    case "in_call": {
      if (agent.handRaised) return "Has something to add";
      const until = agent.silencedUntil === null ? null : new Date(agent.silencedUntil);
      if (until !== null && until > now) return `Muted until ${formatTime(until)}`;
      return "Listening";
    }
  }
}

type Props = {
  call: CallResponse;
  /** Whoever may end it: a Room admin or who started it; the API decides. */
  canEnd: boolean;
  ending: boolean;
  endError: string | null;
  onEnd: () => void;
  now?: Date;
};

/** #1043: the band above the conversation while the Room is in a Google Meet call, with each agent's state. */
export function CallStrip({ call, canEnd, ending, endError, onEnd, now = new Date() }: Props) {
  return (
    <section aria-label="Call" className="flex flex-col gap-2 rounded-lg border border-border bg-accent/40 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-center gap-1.5 text-13 leading-5 font-medium">
          <Phone aria-hidden className="size-3.5 shrink-0" />
          In a Google Meet call
        </p>
        <ul aria-label="Agents in the call" className="flex min-w-0 flex-1 flex-wrap gap-1.5">
          {call.agents.map((agent) => {
            const text = agentCallText(agent, now);
            const gone = agent.state === "left" || agent.state === "failed";
            return (
              <li
                key={agent.agentId}
                className={cn(
                  "flex h-6 items-center gap-1 rounded-full px-2 text-xs leading-normal",
                  agent.state === "failed"
                    ? "border border-destructive text-destructive"
                    : agent.handRaised && agent.state === "in_call"
                      ? "bg-primary text-primary-foreground"
                      : "bg-secondary text-foreground",
                  gone && agent.state !== "failed" && "text-muted-foreground",
                )}
              >
                <span className="font-medium">{agent.name}</span>
                <span aria-hidden>·</span>
                <span>{text}</span>
              </li>
            );
          })}
        </ul>
        {canEnd && (
          <Button type="button" variant="outline" size="sm" onClick={onEnd} disabled={ending}>
            {ending && <Spinner aria-hidden="true" />}
            End call
          </Button>
        )}
      </div>
      {endError !== null && (
        <p role="alert" className="text-13 leading-5 text-destructive">
          {endError}
        </p>
      )}
    </section>
  );
}
