import type { MemoryItem } from "@agora/contracts";
import { History, MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ApiClient } from "@/lib/api.ts";
import { formatDate } from "@/lib/date-format.ts";
import { fetchMemoryHistory, memoryFailureText } from "@/lib/room-memory.ts";
import { Badge } from "./badge.tsx";
import { MemoryEditForm } from "./memory-edit-form.tsx";

const REASON_TEXT: Record<NonNullable<MemoryItem["retractedReason"]>, string> = {
  undo: "Undone",
  outdated: "No longer valid",
  wrong: "Wrong",
  other: "Forgotten",
};

const STATUS_TEXT: Record<MemoryItem["status"], string> = {
  active: "Current",
  suspended: "Suspended",
  conflicted: "In dispute",
  superseded: "Replaced",
  retracted: "Forgotten",
  suggested: "Suggested",
  declined: "Dismissed",
  expired: "Expired",
};

export function MemoryRow({
  item,
  client,
  roomId,
  nameOf,
  now,
  canForget,
  busy,
  onViewMessage,
  onForget,
  onContest,
  onErase,
  onInvalidate,
  onChanged,
  onSignedOut,
}: {
  item: MemoryItem;
  client: ApiClient;
  roomId: string;
  nameOf: (userId: string) => string;
  now: Date;
  canForget: boolean;
  busy: boolean;
  onViewMessage: (seq: number) => void;
  onForget: () => void;
  onContest: () => void;
  onErase: (target: MemoryItem) => void;
  /** Launch pack: "No longer valid" ends the item's validity now, with who and why. */
  onInvalidate?: (() => void) | undefined;
  /** After an Edit saved a new version. */
  onChanged?: (() => void) | undefined;
  onSignedOut?: (() => void) | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState<MemoryItem[] | "loading" | string | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const source = item.sourceSeqs[0];
  const evidence = item.admission?.evidence[0];
  const eraseTarget = item.canErase
    ? item
    : Array.isArray(history)
      ? history.find((version) => version.canErase && !version.erased)
      : undefined;

  async function toggleHistory() {
    if (history !== null && history !== "loading") {
      setHistory(null);
      return;
    }
    setHistory("loading");
    const result = await fetchMemoryHistory(client, roomId, item.memoryId);
    setHistory(
      result.ok
        ? result.value.items
        : memoryFailureText(result.failure === "unauthenticated" ? "unexpected" : result.failure),
    );
  }

  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3">
      {item.status === "conflicted" && (
        <>
          <Badge variant="accent">In dispute</Badge>
          <p className="text-xs text-muted-foreground">
            Sources disagree. This item is not used as a resolved decision.
          </p>
        </>
      )}
      {item.status === "suspended" && (
        <>
          <Badge variant="accent">Suspended</Badge>
          <p className="text-xs text-muted-foreground">Contested. Not used by agents; reprocessing requested.</p>
        </>
      )}
      <p className="text-sm leading-normal break-words">{item.statement}</p>
      {item.admission && <p className="text-xs text-muted-foreground">Recorded automatically</p>}
      {evidence && (
        <p className="text-xs text-muted-foreground">
          {`From a message by ${evidence.author.type === "user" ? nameOf(evidence.author.id) : "an agent"} · ${formatDate(new Date(evidence.assertedAt), now)}`}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {item.confirmedBy && `Confirmed by ${nameOf(item.confirmedBy)} · `}
        {`Valid since ${formatDate(new Date(item.validFrom), now)}`}
        {item.validTo && ` until ${formatDate(new Date(item.validTo), now)}`}
        {item.supersedesId && " · Replaces an earlier version"}
      </p>
      {item.retractedBy && item.retractedAt && (
        <p className="text-xs text-muted-foreground">
          {item.retractedReason ? REASON_TEXT[item.retractedReason] : "Forgotten"} by {nameOf(item.retractedBy)} ·{" "}
          {formatDate(new Date(item.retractedAt), now)}
          {item.retractedNote && ` · “${item.retractedNote}”`}
        </p>
      )}
      {editing && (
        <MemoryEditForm
          client={client}
          roomId={roomId}
          item={item}
          onSignedOut={() => onSignedOut?.()}
          onCancel={() => setEditing(false)}
          onDone={() => {
            setEditing(false);
            onChanged?.();
          }}
        />
      )}
      {item.kind === "commitment" && (item.assigneeUserId || item.dueAt) && (
        <p className="flex flex-wrap items-center gap-2 text-xs">
          {item.assigneeUserId && <span>Assigned to {nameOf(item.assigneeUserId)}</span>}
          {item.dueAt && <span>Due {formatDate(new Date(item.dueAt), now)}</span>}
        </p>
      )}
      <div className="flex flex-wrap gap-1">
        {item.sourceSeqs.length > 0 && (
          <Button variant="ghost" size="sm" aria-expanded={sourcesOpen} onClick={() => setSourcesOpen((open) => !open)}>
            Sources
          </Button>
        )}
        {source !== undefined && (
          <Button variant="ghost" size="sm" onClick={() => onViewMessage(source)}>
            View message
          </Button>
        )}
        <Button variant="ghost" size="sm" aria-expanded={history !== null} onClick={() => void toggleHistory()}>
          <History aria-hidden data-icon="inline-start" />
          History
        </Button>
        {canForget && item.status === "active" && onChanged && !editing && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(true)}>
            Edit
          </Button>
        )}
        {canForget && item.status !== "suspended" && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={onContest}>
            This is wrong
          </Button>
        )}
        {(canForget || eraseTarget) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="More memory actions" disabled={busy}>
                <MoreHorizontal aria-hidden data-icon="inline-start" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              <DropdownMenuGroup>
                {canForget && onInvalidate && (
                  <DropdownMenuItem onSelect={onInvalidate}>No longer valid</DropdownMenuItem>
                )}
                {canForget && <DropdownMenuItem onSelect={onForget}>Forget</DropdownMenuItem>}
                {eraseTarget && (
                  <DropdownMenuItem variant="destructive" onSelect={() => onErase(eraseTarget)}>
                    Delete permanently
                  </DropdownMenuItem>
                )}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {sourcesOpen && (
        <section aria-label="Sources" className="flex flex-col gap-3 border-t border-border pt-2 text-xs">
          {item.admission
            ? item.admission.evidence.map((source) => (
                <div key={`${source.seq}:${source.start}:${source.end}`} className="flex flex-col gap-1">
                  <blockquote className="break-words border-l-2 border-border pl-3">“{source.quote}”</blockquote>
                  <p className="text-muted-foreground">
                    {source.author.type === "user" ? nameOf(source.author.id) : "Agent"} · {`Message #${source.seq}`} ·{" "}
                    {formatDate(new Date(source.assertedAt), now)}
                  </p>
                  <Button variant="ghost" size="sm" className="self-start" onClick={() => onViewMessage(source.seq)}>
                    {`View message #${source.seq}`}
                  </Button>
                </div>
              ))
            : item.sourceSeqs.map((seq) => (
                <Button key={seq} variant="ghost" size="sm" className="self-start" onClick={() => onViewMessage(seq)}>
                  {`View message #${seq}`}
                </Button>
              ))}
          {item.admission && (
            <p className="text-muted-foreground">Validated {formatDate(new Date(item.admission.validatedAt), now)}</p>
          )}
        </section>
      )}
      {history === "loading" && <p className="text-xs text-muted-foreground">Loading History…</p>}
      {typeof history === "string" && history !== "loading" && (
        <p role="alert" className="text-xs text-destructive">
          {history}
        </p>
      )}
      {Array.isArray(history) && (
        <ol aria-label="History" className="flex flex-col gap-1 border-t border-border pt-2 text-xs">
          {history.map((version) => (
            <li key={version.memoryId} className="flex flex-col">
              <span className="font-medium">
                {STATUS_TEXT[version.status]} · {formatDate(new Date(version.recordedAt), now)}
              </span>
              <span className="text-muted-foreground">
                Valid from {formatDate(new Date(version.validFrom), now)}
                {version.validTo && ` until ${formatDate(new Date(version.validTo), now)}`}
              </span>
              <span className="text-muted-foreground">
                Recorded {formatDate(new Date(version.recordedAt), now)}
                {version.supersededAt && ` · Replaced in memory ${formatDate(new Date(version.supersededAt), now)}`}
              </span>
              <span className="break-words text-muted-foreground">
                {version.erased ? "Deleted permanently" : version.statement}
              </span>
              {!version.erased &&
                version.sourceSeqs.map((seq) => (
                  <Button key={seq} variant="ghost" size="sm" className="self-start" onClick={() => onViewMessage(seq)}>
                    {`View message #${seq}`}
                  </Button>
                ))}
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}
