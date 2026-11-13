import type { WaitingOnYouResponse } from "@agora/contracts";
import { AtSign, Bot, CircleCheck, Hourglass, Inbox, ShieldQuestion } from "lucide-react";
import type { ReactNode } from "react";
import { formatDateTime } from "@/lib/date-format.ts";
import { plainPreview } from "@/lib/plain-preview.ts";
import { cn } from "@/lib/utils.ts";
import { LoadError } from "./load-error.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

type Waiting = WaitingOnYouResponse;
type Place = { roomId: string; roomName: string | null };

const ROW_CLASS =
  "flex w-full items-start gap-3 rounded-md px-3 py-2 text-left text-13 leading-5 hover:bg-accent focus-visible:bg-accent focus-visible:outline-none [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0";

const placeOf = (place: Place) => (place.roomName === null ? "your conversation" : `#${place.roomName}`);

/** How long until an approval expires, in words: "Expires in 4 min", "Expired". */
export function expiryOf(expiresAt: string, now: Date): string {
  const minutes = Math.round((new Date(expiresAt).getTime() - now.getTime()) / 60_000);
  if (minutes <= 0) return "Expired";
  if (minutes < 60) return `Expires in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return `Expires in ${hours} h`;
}

function Group({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  if (count === 0) return null;
  const id = `waiting-${label.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1">
      <h2 id={id} className="flex items-center gap-2 px-3 text-xs leading-normal font-medium text-muted-foreground">
        {label}
        <span className="font-normal">{count}</span>
      </h2>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

function Row({
  icon,
  unread,
  onOpen,
  title,
  detail,
  meta,
}: {
  icon: ReactNode;
  unread: boolean;
  onOpen: () => void;
  title: string;
  detail: string | null;
  meta: string;
}) {
  return (
    <li>
      <button type="button" className={ROW_CLASS} onClick={onOpen}>
        {icon}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className={cn("break-words", unread && "font-semibold")}>{title}</span>
          {detail !== null && (
            <span className="line-clamp-2 text-xs leading-normal break-words text-muted-foreground">{detail}</span>
          )}
          <span className="text-11 leading-4 text-muted-foreground">{meta}</span>
        </span>
        {unread && (
          <span className="mt-1.5 size-2 shrink-0 rounded-full bg-(--sidebar-mention)">
            <span className="sr-only">Unread</span>
          </span>
        )}
      </button>
    </li>
  );
}

const RUN_END = {
  replied: (agent: string) => `${agent} replied to you`,
  failed: (agent: string) => `${agent} couldn't respond`,
  limit_reached: (agent: string) => `${agent} stopped at a limit`,
} as const;

/**
 * ADR-0126: "Waiting on you". What needs the person, in groups: approvals they may decide (the soonest to expire
 * first), agents waiting on them, mentions and finished runs (unread first in weight). Each opens its Room. It
 * resolves itself: a decided approval leaves, and a read Room marks its items read.
 */
export function WaitingOnYou({
  waiting,
  now,
  onOpen,
  onRetry,
  prompt,
}: {
  waiting: Waiting | "failed" | null;
  now: Date;
  onOpen: (place: Place) => void;
  onRetry: () => Promise<void>;
  /** The gentle offer of browser notifications, above the groups. */
  prompt?: ReactNode;
}) {
  if (waiting === null) {
    return (
      <p role="status" className="px-3 text-13 text-muted-foreground">
        Loading…
      </p>
    );
  }
  if (waiting === "failed") return <LoadError message="Couldn't load what's waiting on you." onRetry={onRetry} />;
  const total =
    waiting.approvals.length + waiting.agentsWaiting.length + waiting.mentions.length + waiting.finishedRuns.length;
  return (
    <div className="flex flex-col gap-6">
      {prompt}
      {total === 0 ? (
        <div className="flex flex-1 items-center justify-center py-16">
          <WorkEmptyState
            icon={Inbox}
            title="Nothing is waiting on you"
            description="Approvals you can decide, agents waiting for you, mentions and finished runs show up here."
          />
        </div>
      ) : (
        <>
          <Group label="Approvals" count={waiting.approvals.length}>
            {waiting.approvals.map((each) => (
              <Row
                key={each.approvalId}
                icon={<ShieldQuestion aria-hidden />}
                unread
                onOpen={() => onOpen(each)}
                title={`${each.agent.name} needs approval to ${each.operation}${each.toolName ? ` in ${each.toolName}` : ""}`}
                detail={`Asked by ${each.requestedBy.name} in ${placeOf(each)}`}
                meta={expiryOf(each.expiresAt, now)}
              />
            ))}
          </Group>
          <Group label="Agents waiting on you" count={waiting.agentsWaiting.length}>
            {waiting.agentsWaiting.map((each) => (
              <Row
                key={each.approvalId}
                icon={<Hourglass aria-hidden />}
                unread
                onOpen={() => onOpen(each)}
                title={
                  each.kind === "account"
                    ? `${each.agent.name} needs your ${each.toolName ?? "tool"} account`
                    : `${each.agent.name} is waiting for your approval to ${each.operation}`
                }
                detail={`In ${placeOf(each)}`}
                meta={expiryOf(each.expiresAt, now)}
              />
            ))}
          </Group>
          <Group label="Mentions" count={waiting.mentions.length}>
            {waiting.mentions.map((each) => (
              <Row
                key={`${each.roomId}:${each.seq}`}
                icon={each.author.type === "agent" ? <Bot aria-hidden /> : <AtSign aria-hidden />}
                unread={each.unread}
                onOpen={() => onOpen(each)}
                title={`${each.author.name} mentioned you in ${placeOf(each)}`}
                detail={plainPreview(each.snippet)}
                meta={formatDateTime(new Date(each.createdAt), now)}
              />
            ))}
          </Group>
          <Group label="Finished runs" count={waiting.finishedRuns.length}>
            {waiting.finishedRuns.map((each) => (
              <Row
                key={`${each.roomId}:${each.seq}`}
                icon={<CircleCheck aria-hidden />}
                unread={each.unread}
                onOpen={() => onOpen(each)}
                title={`${RUN_END[each.status](each.agent.name)} in ${placeOf(each)}`}
                detail={each.snippet === null ? null : plainPreview(each.snippet)}
                meta={formatDateTime(new Date(each.createdAt), now)}
              />
            ))}
          </Group>
        </>
      )}
    </div>
  );
}
