import type { WaitingOnYouResponse } from "@agora/contracts";
import { AtSign, ChevronDown, ChevronRight, CircleAlert, Hourglass, ShieldQuestion } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { humanize } from "@/lib/approval-preview.ts";
import { formatDate, formatDateTime, formatTime } from "@/lib/date-format.ts";
import { plainPreview } from "@/lib/plain-preview.ts";
import { cn } from "@/lib/utils.ts";
import { LoadError } from "./load-error.tsx";

type Waiting = WaitingOnYouResponse;
/** #1161: `directWith`, on an update, says the place is a direct message, which opens at a Room's address. */
export type WaitingPlace = {
  roomId: string;
  roomName: string | null;
  directWith?: { id: string; name: string } | null;
};
export type WaitingApproval = Waiting["approvals"][number];
export type WaitingFailure = Waiting["failures"][number];
type Update = Waiting["updates"][number];
export type ApprovalChoice = { decision: "approve" } | { decision: "decline"; reason?: string };

const STORY_WORDS = 6;

const placeOf = (place: WaitingPlace) => (place.roomName === null ? "your conversation" : `#${place.roomName}`);

/** How long until an approval expires, in words: "expires in 4 min", "expired". */
export function expiryOf(expiresAt: string, now: Date): string {
  const minutes = Math.round((new Date(expiresAt).getTime() - now.getTime()) / 60_000);
  if (minutes <= 0) return "expired";
  if (minutes < 60) return `expires in ${minutes} min`;
  return `expires in ${Math.round(minutes / 60)} h`;
}

const firstWords = (text: string) => {
  const words = text.split(" ").filter((word) => word !== "");
  return words.length <= STORY_WORDS ? words.join(" ") : `${words.slice(0, STORY_WORDS).join(" ")}…`;
};

/** ADR-0126: the one-line story of a Room's updates: who, and the first words of what they wrote, in order. */
export function storyLine(story: Update["story"]): string {
  return story.map((step) => `${step.name}: ${firstWords(plainPreview(step.text))}`).join(" → ");
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "Today", "Yesterday", or the date, in the reader's time zone. */
function dayOf(at: Date, now: Date): string {
  if (sameDay(at, now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  return sameDay(at, yesterday) ? "Yesterday" : formatDate(at, now);
}

const whenOf = (at: Date, now: Date) => (sameDay(at, now) ? formatTime(at) : formatDateTime(at, now));

const ROW = "flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md px-3 py-2 text-13 leading-5";
const ICON = "size-4 shrink-0 text-muted-foreground";

/** A line of "Needs you": an icon, one line of text, and its actions, which wrap below on a narrow screen. */
function NeedRow({ icon, line, children }: { icon: ReactNode; line: string; children: ReactNode }) {
  return (
    <li className={ROW}>
      {icon}
      <span data-line className="line-clamp-1 min-w-0 flex-1 basis-48 break-all">
        {line}
      </span>
      <span className="flex shrink-0 items-center gap-2">{children}</span>
    </li>
  );
}

function ApprovalRow({
  item,
  now,
  onDecide,
}: {
  item: WaitingApproval;
  now: Date;
  onDecide: (item: WaitingApproval, choice: ApprovalChoice) => Promise<string | null>;
}) {
  const [declining, setDeclining] = useState(false);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const whyId = useId();
  const decide = async (choice: ApprovalChoice) => {
    setBusy(true);
    setError(null);
    const failed = await onDecide(item, choice);
    setBusy(false);
    setError(failed);
  };
  const operation = humanize(item.operation).toLowerCase();
  const line = `${item.agent.name} wants to ${operation}${item.toolName ? ` in ${item.toolName}` : ""} · asked by ${
    item.requestedBy.name
  } in ${placeOf(item)} · ${expiryOf(item.expiresAt, now)}`;
  return (
    <>
      <NeedRow icon={<ShieldQuestion aria-hidden className={ICON} />} line={line}>
        {!declining && (
          <>
            <Button size="sm" disabled={busy} onClick={() => void decide({ decision: "approve" })}>
              Approve
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setDeclining(true)}>
              Decline
            </Button>
          </>
        )}
      </NeedRow>
      {declining && (
        <li className="px-3 pb-2">
          <form
            className="flex flex-wrap items-center gap-2 pl-7"
            onSubmit={(event) => {
              event.preventDefault();
              const reason = why.trim();
              void decide(reason === "" ? { decision: "decline" } : { decision: "decline", reason });
            }}
          >
            <label htmlFor={whyId} className="sr-only">
              Why? (optional) {item.agent.name} reads this and adapts.
            </label>
            <Input
              id={whyId}
              value={why}
              maxLength={500}
              disabled={busy}
              placeholder="Why? (optional)"
              className="h-7 min-w-0 flex-1 basis-40 text-13"
              onChange={(event) => setWhy(event.target.value)}
            />
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setDeclining(false)}>
              Back
            </Button>
            <Button type="submit" size="sm" variant="outline" disabled={busy}>
              Decline
            </Button>
          </form>
        </li>
      )}
      {error !== null && (
        <li role="alert" className="px-3 pb-2 pl-10 text-xs leading-normal text-destructive">
          {error}
        </li>
      )}
    </>
  );
}

function FailureRow({
  item,
  now,
  onRetryRun,
}: {
  item: WaitingFailure;
  now: Date;
  onRetryRun: (item: WaitingFailure) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const what = item.status === "failed" ? "couldn't respond" : "stopped at a limit";
  const times = item.count > 1 ? ` ${item.count}×` : "";
  const line = `${item.agent.name} ${what}${times} in ${placeOf(item)} · last ${whenOf(new Date(item.lastAt), now)}`;
  return (
    <>
      <NeedRow icon={<CircleAlert aria-hidden className={ICON} />} line={line}>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setFailed(!(await onRetryRun(item)));
            setBusy(false);
          }}
        >
          Retry
        </Button>
      </NeedRow>
      {failed && (
        <li role="alert" className="px-3 pb-2 pl-10 text-xs leading-normal text-destructive">
          Couldn't retry. Try again.
        </li>
      )}
    </>
  );
}

function UpdateRow({ item, onOpen }: { item: Update; onOpen: (place: WaitingPlace) => void }) {
  // #1161: a direct message's line is by the other person's name.
  const title =
    item.directWith !== null
      ? item.directWith.name
      : item.roomName === null
        ? `Your conversation with ${item.people.join(", ")}`
        : `#${item.roomName}`;
  const count = item.unread > 0 ? item.unread : item.count;
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(item)}
        className="flex w-full min-w-0 flex-col gap-0.5 rounded-md px-3 py-2 text-left text-13 leading-5 hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
      >
        <span className="flex w-full min-w-0 items-center gap-2">
          <span className={cn("min-w-0 truncate", item.unread > 0 && "font-semibold")}>{title}</span>
          {item.roomName !== null && (
            <span className="min-w-0 flex-1 truncate text-muted-foreground">· {item.people.join(", ")}</span>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums">
            {count}
            <ChevronRight aria-hidden className="size-3.5" />
          </span>
        </span>
        {/* ADR-0126: the one-line cut follows data-line, so the test that reads the marker proves the cut */}
        <span data-line className="text-xs leading-normal break-all text-muted-foreground data-line:line-clamp-1">
          {storyLine(item.story)}
        </span>
      </button>
    </li>
  );
}

function SectionTitle({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="px-3 text-xs leading-normal font-medium tracking-wide text-muted-foreground uppercase">
      {children}
    </h2>
  );
}

/**
 * ADR-0126: "Waiting on you". First what needs the person, each with its action in line: approvals they may decide,
 * agents waiting on them, the runs they asked for that failed, one line per Room and agent, and the direct mentions of
 * them not read nor answered (#1156), one line per Room with who named them and how often. Then the updates
 * since they left, one line per Room with its story, by day; the Rooms already read fold under "Earlier".
 */
export function WaitingOnYou({
  waiting,
  now,
  onOpen,
  onRetry,
  onDecide,
  onRetryRun,
  onMarkAllRead,
  prompt,
}: {
  waiting: Waiting | "failed" | null;
  now: Date;
  onOpen: (place: WaitingPlace) => void;
  /** Reads the page again after a failed reading. */
  onRetry: () => Promise<void>;
  /** Sends a decision; resolves with what to say when it failed, or `null`. */
  onDecide: (item: WaitingApproval, choice: ApprovalChoice) => Promise<string | null>;
  /** "Retry" on a failed run (ADR-0040); false when it could not be sent. */
  onRetryRun: (item: WaitingFailure) => Promise<boolean>;
  onMarkAllRead: () => Promise<void>;
  /** The compact offer of browser notifications, under the header. */
  prompt?: ReactNode;
}) {
  const [earlierOpen, setEarlierOpen] = useState(false);
  const [marking, setMarking] = useState(false);
  const ids = useId();
  if (waiting === null) {
    return (
      <p role="status" className="px-3 text-13 text-muted-foreground">
        Loading…
      </p>
    );
  }
  if (waiting === "failed") return <LoadError message="Couldn't load what's waiting on you." onRetry={onRetry} />;
  const fresh = waiting.updates.filter((each) => each.unread > 0);
  const earlier = waiting.updates.filter((each) => each.unread === 0);
  const days: Array<{ label: string; items: Update[] }> = [];
  for (const each of fresh) {
    const label = dayOf(new Date(each.lastAt), now);
    const day = days.find((found) => found.label === label);
    if (day) day.items.push(each);
    else days.push({ label, items: [each] });
  }
  const updates = waiting.updatesSinceYouLeft;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3">
          <p className="min-w-0 flex-1 text-13 leading-5 text-muted-foreground">
            {waiting.needsYou} need you · {updates} {updates === 1 ? "update" : "updates"} since you left
          </p>
          {updates > 0 && (
            <Button
              size="sm"
              variant="ghost"
              disabled={marking}
              onClick={async () => {
                setMarking(true);
                await onMarkAllRead();
                setMarking(false);
              }}
            >
              Mark all read
            </Button>
          )}
        </div>
        {prompt}
      </div>

      <section aria-labelledby={`${ids}-needs`} className="flex flex-col gap-1">
        <SectionTitle id={`${ids}-needs`}>Needs you</SectionTitle>
        {waiting.needsYou === 0 ? (
          <p className="px-3 py-2 text-13 leading-5">Nothing needs you. You're all caught up.</p>
        ) : (
          <ul className="flex flex-col">
            {waiting.approvals.map((each) => (
              <ApprovalRow key={each.approvalId} item={each} now={now} onDecide={onDecide} />
            ))}
            {waiting.agentsWaiting.map((each) => (
              <NeedRow
                key={each.approvalId}
                icon={<Hourglass aria-hidden className={ICON} />}
                line={`${
                  each.kind === "account"
                    ? `${each.agent.name} needs your ${each.toolName ?? "tool"} account`
                    : `${each.agent.name} is waiting for your approval to ${humanize(each.operation).toLowerCase()}`
                } in ${placeOf(each)} · ${expiryOf(each.expiresAt, now)}`}
              >
                <Button size="sm" variant="outline" onClick={() => onOpen(each)}>
                  Open
                </Button>
              </NeedRow>
            ))}
            {waiting.failures.map((each) => (
              <FailureRow key={`${each.roomId}:${each.agent.id}`} item={each} now={now} onRetryRun={onRetryRun} />
            ))}
            {waiting.mentions.map((each) => (
              <NeedRow
                key={each.roomId}
                icon={<AtSign aria-hidden className={ICON} />}
                line={`${each.mentionedBy.map((who) => who.name).join(", ")} mentioned you${
                  each.count > 1 ? ` ${each.count}×` : ""
                } in ${placeOf(each)} · ${each.count > 1 ? "last " : ""}${whenOf(new Date(each.lastAt), now)}`}
              >
                <Button size="sm" variant="outline" onClick={() => onOpen(each)}>
                  Open
                </Button>
              </NeedRow>
            ))}
          </ul>
        )}
      </section>

      {days.length > 0 && (
        <section aria-labelledby={`${ids}-updates`} className="flex flex-col gap-3">
          <SectionTitle id={`${ids}-updates`}>Updates</SectionTitle>
          {days.map((day, index) => (
            <div key={day.label} className="flex flex-col gap-1">
              <h3 id={`${ids}-day-${index}`} className="px-3 text-xs leading-normal text-muted-foreground">
                {day.label}
              </h3>
              <ul aria-labelledby={`${ids}-day-${index}`} className="flex flex-col">
                {day.items.map((each) => (
                  <UpdateRow key={each.roomId} item={each} onOpen={onOpen} />
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      {earlier.length > 0 && (
        <section aria-label="Earlier" className="flex flex-col gap-1">
          <h2>
            <button
              type="button"
              aria-expanded={earlierOpen}
              aria-controls={`${ids}-earlier`}
              onClick={() => setEarlierOpen((open) => !open)}
              className="flex items-center gap-1 rounded-md px-3 py-1 text-xs leading-normal font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              {earlierOpen ? (
                <ChevronDown aria-hidden className="size-3.5" />
              ) : (
                <ChevronRight aria-hidden className="size-3.5" />
              )}
              Earlier
              <span className="font-normal normal-case">{earlier.length}</span>
            </button>
          </h2>
          {earlierOpen && (
            <ul id={`${ids}-earlier`} className="flex flex-col">
              {earlier.map((each) => (
                <UpdateRow key={each.roomId} item={each} onOpen={onOpen} />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
