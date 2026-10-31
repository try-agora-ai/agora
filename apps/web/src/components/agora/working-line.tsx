import { CircleAlert, OctagonPause } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils.ts";
import { WorkingDots } from "./working-dots.tsx";

type Limit = "step_limit" | "active_time_limit" | "cost_limit";

/** #648: a place the line leads to, at its own address, opened in the app without reloading it. */
type Destination = { href: string; open: () => void };

/**
 * A run whose line the Room shows until dismissed (#20): it failed or stopped at a limit and did not respond, or it
 * was stopped before writing anything (#37); its agent's name, and Dismiss and Try again for who may.
 */
export type RunNotice = {
  runId: string;
  kind: "not_responded" | "stopped";
  agent: string;
  /** The limit a run that did not respond stopped at; none for one that failed (#233). */
  limit?: Limit | undefined;
  /** Only for who asked for the run and the Room's admins (founder's decision on #103). */
  onDismiss?: (() => void) | undefined;
  /** #233: the same people, on a run that did not respond; never on one someone asked to stop. */
  onRetry?: (() => void) | undefined;
  /** #648: the run in Runs, where why it failed is (ADR-0040); only for who sees Runs, the Owners. */
  seeRun?: Destination | undefined;
  /** #648: the agent's editor, for who manages the agent. */
  editAgent?: Destination | undefined;
  /** #485: the Dismiss or Try again that did not go through, so the line that comes back says so. */
  failed?: "dismiss" | "retry" | undefined;
};

const FAILED_TEXT = {
  dismiss: "Couldn't dismiss this. Try again in a moment.",
  retry: "Couldn't try this again. Try again in a moment.",
} as const;

/**
 * #320: what the only agent working is doing, and when it started by this browser's clock (`useRoomLog`). #522: the
 * model's and the gate's steps too.
 */
type AgentStep = {
  kind: "searching_library" | "waiting_for_model" | "writing" | "checking_reply" | "writing_again";
  startedAt: number;
};

type Props = {
  /** The agents whose run is working, each once (#19). */
  names: string[];
  waiting?: { agent: string; target: string }[];
  queued?: number;
  /** The step of the agent working when it is the only one; several agents are said only to write. */
  step?: AgentStep | undefined;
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
 * What the line says, always in English, whatever the conversation's language. #233 (founder's decision of
 * 2026-10-17, ADR-0040): a run that failed or stopped at a limit "couldn't respond", without the technical reason,
 * which only the Owner's Runs show. #37: a run stopped before writing keeps the words of the notice after the text
 * of one stopped once it had written some.
 */
const TEXT: Record<RunNotice["kind"], string> = {
  not_responded: "couldn't respond",
  stopped: "was stopped before finishing · nothing was posted",
};

/**
 * ADR-0040 (founder's decision of 2026-10-17, after the research on Dust): under "couldn't respond", a short sentence
 * for each limit, in words for who reads the Room; a failure of the provider or an unexpected error says none.
 */
const LIMIT_SENTENCE: Record<Limit, string> = {
  cost_limit: "This message used too many resources.",
  step_limit: "Too many steps, try narrowing down the question.",
  active_time_limit: "It took too long.",
};

/**
 * #320: what the line says of each step, in place of "is writing…". Never what the tool was asked. #522 (ADR-0079, as
 * Dust's "Thinking"): never a piece of the reply nor its length either.
 */
const STEP_TEXT: Record<AgentStep["kind"], string> = {
  searching_library: "is searching the Library",
  waiting_for_model: "is thinking",
  writing: "is writing",
  checking_reply: "is checking its answer",
  writing_again: "is writing it again",
};

/** "0:18", "1:05": minutes and seconds, as pen.dev's Working line (State=One) shows the time. */
function clockOf(ms: number): string {
  const seconds = Math.floor(ms / 1_000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * The time of the step, counted on each second from its start. The start lives outside the line, so the line moving
 * between the conversation and above the composer, which mounts it again, does not count the time over.
 */
function useElapsed(step: AgentStep | undefined): number | undefined {
  const [, setTicks] = useState(0);
  const counting = step !== undefined;
  useEffect(() => {
    if (!counting) return;
    const tick = setInterval(() => setTicks((ticks) => ticks + 1), 1_000);
    return () => clearInterval(tick);
  }, [counting]);
  if (!step) return undefined;
  return Math.max(0, Date.now() - step.startedAt);
}

const action = "shrink-0 font-medium text-primary hover:underline";

/** A link of the line: a click opens it in the app; a click with a modifier, as any link, in a new tab. */
function LineLink({ to, children }: { to: Destination; children: string }) {
  return (
    <a
      href={to.href}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        to.open();
      }}
      className={action}
    >
      {children}
    </a>
  );
}

const frame = (placement: Props["placement"]) =>
  cn(
    "flex items-center gap-2 text-13 leading-5",
    placement === "inline"
      ? "py-1 pl-10"
      : "self-center rounded-lg border border-border bg-background px-3 py-2 shadow-pinned",
  );

/**
 * pen.dev: Conversation / Working line (State=Stopped|Failed, #176). For everyone in the Room until dismissed or tried
 * again: the icon, the agent in medium, what happened muted, See why in Runs and Edit agent (#648), Try again (#233)
 * and Dismiss. View, which opens the Activity panel, comes with the panel.
 */
function NoticeLine({ notice, placement }: { notice: RunNotice; placement: Props["placement"] }) {
  const Icon = notice.kind === "not_responded" ? CircleAlert : OctagonPause;
  return (
    <div
      role="status"
      aria-label={`${notice.agent} needs attention`}
      data-placement={placement}
      className={frame(placement)}
    >
      <Icon
        aria-hidden
        className={cn(
          "size-4 shrink-0",
          notice.kind === "not_responded" ? "text-destructive" : "text-muted-foreground",
        )}
      />
      <div className="flex min-w-0 flex-col">
        <p className="flex min-w-0 items-center gap-1">
          <span className="truncate font-medium text-foreground">{notice.agent}</span>{" "}
          <span className="text-muted-foreground">{TEXT[notice.kind]}</span>
        </p>
        {notice.limit && <p className="text-muted-foreground">{LIMIT_SENTENCE[notice.limit]}</p>}
        {notice.failed && <p className="text-destructive">{FAILED_TEXT[notice.failed]}</p>}
      </div>
      {notice.seeRun && <LineLink to={notice.seeRun}>See why in Runs</LineLink>}
      {notice.editAgent && <LineLink to={notice.editAgent}>Edit agent</LineLink>}
      {notice.onRetry && (
        <button type="button" onClick={notice.onRetry} className={action}>
          Try again
        </button>
      )}
      {notice.onDismiss && (
        <button type="button" onClick={notice.onDismiss} className={action}>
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
export function WorkingLine({ names, step, waiting = [], queued = 0, notices = [], placement }: Props) {
  const shown = names.length === 1 ? step : undefined;
  const elapsed = useElapsed(shown);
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
              {names.length > 1
                ? "are working"
                : waiting.length > 0 || queued > 0
                  ? "is working"
                  : shown
                    ? STEP_TEXT[shown.kind]
                    : "is writing…"}
              {waiting.map(({ agent, target }) => (
                <span key={agent}>
                  {" "}
                  · {agent} is waiting for @{target}
                </span>
              ))}
              {queued > 0 && <span> · {queued} waiting</span>}
            </span>
            {elapsed !== undefined && (
              <>
                {" "}
                <span className="shrink-0 text-muted-foreground">· {clockOf(elapsed)}</span>
              </>
            )}
          </p>
        </div>
      )}
    </>
  );
}
