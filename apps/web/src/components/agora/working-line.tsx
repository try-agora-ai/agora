import { CircleAlert, OctagonPause } from "lucide-react";
import { useEffect, useState } from "react";
import { PROVIDER_AUTH_FAILURE } from "@/lib/model-failure.ts";
import { cn } from "@/lib/utils.ts";
import { Avatar } from "./avatar.tsx";
import { WorkingDots } from "./working-dots.tsx";

type Limit = "step_limit" | "active_time_limit" | "cost_limit" | "credit_limit" | "plan_held" | "agent_cap";

/** #648: a place the line leads to, at its own address, opened in the app without reloading it. */
type Destination = { href: string; open: () => void };

/**
 * A run whose line the Room shows until dismissed (#20): it failed or stopped at a limit and did not respond, or it
 * was stopped before writing anything (#37); its agent's name, and Dismiss and Try again for who may.
 */
export type RunNotice = {
  runId: string;
  /** #1119: the seq of the message that asked for the run; the line stays right after it. */
  triggerSeq: number;
  kind: "not_responded" | "stopped";
  agent: string;
  /** The limit a run that did not respond stopped at; none for one that failed (#233). */
  limit?: Limit | undefined;
  /** #1157: a run that failed because Agora could not authenticate with the model's provider. */
  cause?: "provider_auth" | undefined;
  /** Only for who asked for the run and the Room's admins (founder's decision on #103). */
  onDismiss?: (() => void) | undefined;
  /** #233: the same people, on a run that did not respond; never on one someone asked to stop. */
  onRetry?: (() => void) | undefined;
  /** #648: the run in Runs, where why it failed is (ADR-0040); only for who sees Runs, the Owners. */
  seeRun?: Destination | undefined;
  /** #648: the agent's editor, for who manages the agent. */
  editAgent?: Destination | undefined;
  /** #1340: Manage → Billing, on a Run out of credits, for who manages billing (an Owner). */
  seeBilling?: Destination | undefined;
  /** #485: the Dismiss or Try again that did not go through, so the line that comes back says so. */
  failed?: "dismiss" | "retry" | undefined;
};

const FAILED_TEXT = {
  dismiss: "Couldn't dismiss this. Try again in a moment.",
  retry: "Couldn't try this again. Try again in a moment.",
} as const;

/**
 * #320, #522: a step of a run, and when it started by this browser's clock (`useRoomLog`). #873: one per agent, as each
 * has its own line.
 */
type AgentStep = {
  kind: "searching_library" | "waiting_for_model" | "writing" | "checking_reply" | "writing_again";
  startedAt: number;
};

/** #873: a line of the work going on: one agent, what it does and, for who may, Stop. */
export type WorkingAgent = {
  agentId?: string | undefined;
  key: string;
  name: string;
  text: string;
  /** The step whose time the line counts. */
  startedAt?: number | undefined;
  onStop?: (() => void) | undefined;
};

type Props = {
  /** #873: one line each, where its reply will show, as someone typing. */
  agents: WorkingAgent[];
  /** The runs that stopped or failed and that nobody dismissed (#20), each on a line of its own. */
  notices?: RunNotice[];
  /** pen.dev Placement: after the last message, or pinned above the composer while the conversation is scrolled up. */
  placement: "inline" | "pinned";
};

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
 * for each limit, in words for who reads the Room; a failure of the provider or an unexpected error says none. #1157
 * (ADR-0040, amended): a failure of Agora's own auth with the model's provider says so, not to blame the model.
 */
const LIMIT_SENTENCE: Record<Exclude<Limit, BillingLimit>, string> = {
  cost_limit: "This message used too many resources.",
  step_limit: "Too many steps, try narrowing down the question.",
  active_time_limit: "It took too long.",
};

/**
 * #1332 (ADR-0151): the workspace ran out of credits, when its Run was asked for or before a call to the model; the
 * line says so in place of "couldn't respond", and nothing was posted.
 */
const OUT_OF_CREDITS = "can't start: this workspace is out of credits";

/** #1349 (ADR-0152): the workspace's plan is held, its payment not made after the grace; nothing was posted. */
const PLAN_HELD = "can't start: this workspace's plan is on hold, pending payment";

/** #1369 (ADR-0164): the agent reached a usage limit whoever manages Billing set for it; nothing was posted. */
const AGENT_CAP = "can't start: it reached its usage limit";

/** The limits of billing, which say their own sentence in place of "couldn't respond", and none under it. */
type BillingLimit = "credit_limit" | "plan_held" | "agent_cap";
const BILLING_SENTENCE: Record<BillingLimit, string> = {
  credit_limit: OUT_OF_CREDITS,
  plan_held: PLAN_HELD,
  agent_cap: AGENT_CAP,
};
const isBillingLimit = (limit: Limit | undefined): limit is BillingLimit =>
  limit === "credit_limit" || limit === "plan_held" || limit === "agent_cap";

/**
 * #320: what the line says of each step, in place of "is writing…". Never what the tool was asked. #522 (ADR-0079, as
 * Dust's "Thinking"): never a piece of the reply nor its length either.
 */
export const STEP_TEXT: Record<AgentStep["kind"], string> = {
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
function useElapsed(startedAt: number | undefined): number | undefined {
  const [, setTicks] = useState(0);
  const counting = startedAt !== undefined;
  useEffect(() => {
    if (!counting) return;
    const tick = setInterval(() => setTicks((ticks) => ticks + 1), 1_000);
    return () => clearInterval(tick);
  }, [counting]);
  if (startedAt === undefined) return undefined;
  return Math.max(0, Date.now() - startedAt);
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
      ? "py-1 pl-11"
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
          <span className="text-muted-foreground">
            {isBillingLimit(notice.limit) ? BILLING_SENTENCE[notice.limit] : TEXT[notice.kind]}
          </span>
        </p>
        {notice.limit && !isBillingLimit(notice.limit) && (
          <p className="text-muted-foreground">{LIMIT_SENTENCE[notice.limit]}</p>
        )}
        {notice.cause === "provider_auth" && <p className="text-muted-foreground">{`${PROVIDER_AUTH_FAILURE}.`}</p>}
        {notice.failed && <p className="text-destructive">{FAILED_TEXT[notice.failed]}</p>}
      </div>
      {notice.seeRun && <LineLink to={notice.seeRun}>See why in Runs</LineLink>}
      {notice.editAgent && <LineLink to={notice.editAgent}>Edit agent</LineLink>}
      {notice.seeBilling && <LineLink to={notice.seeBilling}>Go to Billing</LineLink>}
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

function AgentRow({ agent, placement }: { agent: WorkingAgent; placement: Props["placement"] }) {
  const elapsed = useElapsed(agent.startedAt);
  return (
    <div data-run="" className="flex min-w-0 items-center gap-2 text-13 leading-5">
      {placement === "inline" && (
        <Avatar kind="agent" agentId={agent.agentId} name={agent.name} className="mr-1 size-8 shrink-0" />
      )}
      <WorkingDots />
      {/* #873: one line tall at any width: a line that grew would move the messages above it. */}
      <p className="flex min-w-0 items-center gap-x-1">
        <span className="min-w-0 truncate font-medium text-foreground">{agent.name}</span>{" "}
        <span data-run-text="" title={agent.text} className="min-w-0 truncate text-muted-foreground">
          {agent.text}
        </span>
        {elapsed !== undefined && (
          <>
            {" "}
            <span className="shrink-0 text-muted-foreground">· {clockOf(elapsed)}</span>
          </>
        )}
      </p>
      {agent.onStop && (
        <button type="button" onClick={agent.onStop} className={action}>
          Stop
        </button>
      )}
    </div>
  );
}

/**
 * pen.dev: Conversation / Working line (Placement=Inline|Pinned; #176). The only sign of agent work in the conversation
 * (#873: a line per agent, not a mark in the message that asked): the agent, what it does muted, its time and Stop, 13 px.
 * Nothing of it enters the Room's log. Nothing is shown while no agent works. View, which opens the Activity panel,
 * comes with the panel. Above it, a line for each run that stopped or failed (#20).
 */
export function WorkingLine({ agents, notices = [], placement }: Props) {
  return (
    <>
      {notices.map((notice) => (
        <NoticeLine key={notice.runId} notice={notice} placement={placement} />
      ))}
      {agents.length > 0 && (
        <div
          role="status"
          aria-label="Agents working"
          data-placement={placement}
          className={cn(
            "flex min-w-0 flex-col gap-1",
            placement === "pinned" &&
              "self-center rounded-lg border border-border bg-background px-3 py-2 shadow-pinned",
          )}
        >
          {agents.map((agent) => (
            <AgentRow key={agent.key} agent={agent} placement={placement} />
          ))}
        </div>
      )}
    </>
  );
}
