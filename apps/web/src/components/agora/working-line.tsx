import { CircleAlert, OctagonPause } from "lucide-react";
import type { RunNeedingAttention } from "@/hooks/use-runs-needing-attention.ts";
import { cn } from "@/lib/utils.ts";
import { WorkingDots } from "./working-dots.tsx";

/** A run whose line the Room shows until dismissed (#20): its agent's name, and Dismiss for who may. */
export type RunNotice = Pick<RunNeedingAttention, "runId" | "status" | "reason"> & {
  agent: string;
  /** Only for who asked for the run and the Room's admins (founder's decision on #103). */
  onDismiss?: (() => void) | undefined;
};

type Props = {
  /** The agents whose run is working, each once (#19). */
  names: string[];
  /** The runs that stopped or failed and that nobody dismissed (#20), each on a line of its own. */
  notices?: RunNotice[];
  /** pen.dev Placement: after the last message, or pinned above the composer while the conversation is scrolled up. */
  placement: "inline" | "pinned";
};

/** #19: "Atlas", "Atlas and Iris", and from three agents on two names and how many more, so the line never wraps. */
function agentsOf(names: string[]): string {
  const [first = "", second = ""] = names;
  if (names.length === 1) return first;
  if (names.length === 2) return `${first} and ${second}`;
  return `${first}, ${second} and ${names.length - 2} more`;
}

/**
 * #20: why the run stopped or failed, in plain words and always in English, whatever the conversation's language;
 * never the provider's answer.
 */
const WHY: Record<RunNotice["reason"], string> = {
  step_limit: "stopped at the step limit",
  active_time_limit: "stopped at the time limit",
  cost_limit: "stopped at the cost limit",
  model_unavailable: "couldn't finish: the model didn't respond",
  model_refused: "couldn't finish: the model refused the request",
  timeout: "couldn't finish: it ran out of time",
  unexpected_error: "couldn't finish: something went wrong",
  // #37 decision: the same words as the notice after the text of a run cancelled once it had written some.
  nothing_posted: "was stopped before finishing",
};

const frame = (placement: Props["placement"]) =>
  cn(
    "flex items-center gap-2 text-[13px] leading-5",
    placement === "inline"
      ? "py-1 pl-10"
      : "self-center rounded-lg border border-border bg-background px-3 py-2 shadow-pinned",
  );

/**
 * pen.dev: Conversation / Working line (State=Stopped|Failed, #176). For everyone in the Room until dismissed: the
 * icon, the agent in medium, why muted, and Dismiss. No Try again: mentioning the agent again asks it anew. View,
 * which opens the Activity panel, comes with the panel.
 */
function NoticeLine({ notice, placement }: { notice: RunNotice; placement: Props["placement"] }) {
  const Icon = notice.status === "failed" ? CircleAlert : OctagonPause;
  return (
    <div
      role="status"
      aria-label={`${notice.agent} needs attention`}
      data-placement={placement}
      className={frame(placement)}
    >
      <Icon
        aria-hidden
        className={cn("size-4 shrink-0", notice.status === "failed" ? "text-destructive" : "text-muted-foreground")}
      />
      <p className="flex min-w-0 items-center gap-1">
        <span className="truncate font-medium text-foreground">{notice.agent}</span>{" "}
        <span className="text-muted-foreground">{WHY[notice.reason]} · nothing was posted</span>
      </p>
      {notice.onDismiss && (
        <button type="button" onClick={notice.onDismiss} className="shrink-0 font-medium text-primary hover:underline">
          Dismiss
        </button>
      )}
    </div>
  );
}

/**
 * pen.dev: Conversation / Working line (State=One|Several, Placement=Inline|Pinned; #176). The only sign of agent
 * work in the conversation, one line for the whole Room: the dots, the agents in medium and what they do muted, 13 px.
 * Nothing of it enters the Room's log. Nothing is shown while no agent works. View, which opens the Activity panel,
 * comes with the panel. Above it, a line for each run that stopped or failed (#20).
 */
export function WorkingLine({ names, notices = [], placement }: Props) {
  return (
    <>
      {notices.map((notice) => (
        <NoticeLine key={notice.runId} notice={notice} placement={placement} />
      ))}
      {names.length > 0 && (
        <div role="status" aria-label="Agents working" data-placement={placement} className={frame(placement)}>
          <WorkingDots />
          <p className="flex min-w-0 items-center gap-1">
            <span className="truncate font-medium text-foreground">{agentsOf(names)}</span>{" "}
            <span className="shrink-0 text-muted-foreground">
              {names.length === 1 ? "is writing…" : "are writing…"}
            </span>
          </p>
        </div>
      )}
    </>
  );
}
