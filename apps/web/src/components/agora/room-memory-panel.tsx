import type { MemoryItem, MemoryKind, RoomEvent, RoomMemoryResponse } from "@agora/contracts";
import { History, LockKeyhole } from "lucide-react";
import { type KeyboardEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ApiClient } from "@/lib/api.ts";
import { formatDate } from "@/lib/date-format.ts";
import {
  eraseMemory,
  fetchMemoryHistory,
  fetchRoomMemory,
  forgetMemory,
  type MemoryChangeResult,
  memoryFailureText,
  setRoomMemory,
} from "@/lib/room-memory.ts";
import { Badge } from "./badge.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { LoadError } from "./load-error.tsx";
import { SidePanelHeader } from "./side-panel-header.tsx";

/** #988 (ADR-0110): the sections of the panel, one per kind, in this order. */
const SECTIONS: Array<{ kind: MemoryKind; title: string }> = [
  { kind: "decision", title: "Decisions" },
  { kind: "commitment", title: "Owners & deadlines" },
  { kind: "fact", title: "Facts" },
  { kind: "open_question", title: "Open questions" },
];

const KIND_NAMES: Record<MemoryKind, string> = {
  decision: "decision",
  commitment: "commitment",
  fact: "fact",
  open_question: "open question",
};

const STATUS_TEXT: Record<MemoryItem["status"], string> = {
  active: "Current",
  superseded: "Replaced",
  retracted: "Forgotten",
  suggested: "Suggested",
  declined: "Dismissed",
  expired: "Expired",
};

type Props = {
  client: ApiClient;
  roomId: string;
  /** The Room's log: a `memory.*` event, here or from someone else, reads the panel again. */
  events: RoomEvent[];
  /** A person's name by user id, also of who left. */
  nameOf: (userId: string) => string;
  onClose: () => void;
  /** Takes the conversation to the message an item came from. */
  onViewMessage: (seq: number) => void;
  /** What the person may do now, for "Mark as decision" on the messages. */
  onLoaded: (memory: RoomMemoryResponse) => void;
  onSignedOut: () => void;
  /** The day the panel compares deadlines with; now by default. */
  now?: Date;
};

type Load =
  | { state: "loading" }
  | { state: "failed"; message: string }
  | { state: "loaded"; memory: RoomMemoryResponse };

/**
 * #988 (ADR-0110): the side panel "Room memory": what the Room confirmed, by kind, each with its source message, its
 * History, "Still true?" past a deadline, Forget and, for an admin or who confirmed it, Delete permanently. An admin
 * turns the memory on and off; off, the items stay, read-only.
 */
export function RoomMemoryPanel({
  client,
  roomId,
  events,
  nameOf,
  onClose,
  onViewMessage,
  onLoaded,
  onSignedOut,
  now = new Date(),
}: Props) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [reloads, setReloads] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [erasing, setErasing] = useState<MemoryItem | null>(null);
  const [eraseError, setEraseError] = useState<string | null>(null);
  const lastChange = events.findLast((event) => event.type.startsWith("memory."))?.seq;

  useEffect(() => {
    void lastChange;
    void reloads;
    const controller = new AbortController();
    void fetchRoomMemory(client, roomId, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) {
        setLoad({ state: "loaded", memory: result.value });
        onLoaded(result.value);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setLoad({ state: "failed", message: "Could not load Room memory." });
    });
    return () => controller.abort();
  }, [client, roomId, lastChange, reloads, onLoaded, onSignedOut]);

  async function act(key: string, change: () => Promise<{ ok: true } | Exclude<MemoryChangeResult, { ok: true }>>) {
    setBusy(key);
    setError(null);
    const result = await change();
    setBusy(null);
    if (result.ok) {
      setReloads((count) => count + 1);
      return true;
    }
    if (result.failure === "unauthenticated") onSignedOut();
    else setError(result.failure === "refused" ? result.message : memoryFailureText(result.failure));
    return false;
  }

  function closeOnEscape(event: KeyboardEvent) {
    if (event.key === "Escape" && erasing === null) onClose();
  }

  const memory = load.state === "loaded" ? load.memory : null;
  return (
    <aside
      aria-label="Room memory"
      onKeyDown={closeOnEscape}
      className="flex h-svh w-100 max-w-full shrink-0 max-xl:absolute max-xl:inset-0 max-xl:z-30 max-xl:w-full flex-col overflow-y-auto border-l border-border bg-muted text-13 leading-normal"
    >
      <div className="sticky top-0 z-30 bg-muted">
        <SidePanelHeader title="Room memory" onClose={onClose} />
      </div>
      <div className="flex flex-1 flex-col gap-5 px-5 pb-5">
        {load.state === "loading" && <p className="text-muted-foreground">Loading Room memory…</p>}
        {load.state === "failed" && (
          <LoadError message={load.message} onRetry={() => setReloads((count) => count + 1)} />
        )}
        {memory && (
          <>
            {!memory.enabled && (
              <p role="note" className="rounded-lg border border-border p-3 text-muted-foreground">
                Memory is off. Its items stay here, read-only, and agents don't use them.
              </p>
            )}
            {memory.canManage && (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                disabled={busy === "settings"}
                onClick={() => void act("settings", () => setRoomMemory(client, roomId, !memory.enabled))}
              >
                {memory.enabled ? "Turn memory off" : "Turn memory on"}
              </Button>
            )}
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            {memory.items.length === 0 ? (
              <p className="text-muted-foreground">
                Nothing here yet. Use “Mark as decision” on a message to keep what the Room decided.
              </p>
            ) : (
              SECTIONS.map(({ kind, title }) => {
                const items = memory.items.filter((item) => item.kind === kind);
                return (
                  items.length > 0 && (
                    <section key={kind} aria-label={title} className="flex flex-col gap-2">
                      <h3 className="text-sm leading-normal font-semibold">{title}</h3>
                      <ul className="flex flex-col gap-2">
                        {items.map((item) => (
                          <MemoryRow
                            key={item.memoryId}
                            item={item}
                            client={client}
                            roomId={roomId}
                            nameOf={nameOf}
                            now={now}
                            canForget={memory.canChange}
                            busy={busy === item.memoryId}
                            onViewMessage={onViewMessage}
                            onForget={() =>
                              void act(item.memoryId, () =>
                                forgetMemory(client, roomId, item.memoryId, crypto.randomUUID()),
                              )
                            }
                            onErase={() => {
                              setEraseError(null);
                              setErasing(item);
                            }}
                          />
                        ))}
                      </ul>
                    </section>
                  )
                );
              })
            )}
            {/* ADR-0110: Forget never takes away the right to delete permanently; who has it still sees the item. */}
            {memory.forgotten.length > 0 && (
              <section aria-label="Forgotten" className="flex flex-col gap-2">
                <h3 className="text-sm leading-normal font-semibold">Forgotten</h3>
                <p className="text-xs text-muted-foreground">
                  No longer in Room memory. You can still delete them permanently.
                </p>
                <ul className="flex flex-col gap-2">
                  {memory.forgotten.map((item) => (
                    <MemoryRow
                      key={item.memoryId}
                      item={item}
                      client={client}
                      roomId={roomId}
                      nameOf={nameOf}
                      now={now}
                      canForget={false}
                      busy={busy === item.memoryId}
                      onViewMessage={onViewMessage}
                      onForget={() => undefined}
                      onErase={() => {
                        setEraseError(null);
                        setErasing(item);
                      }}
                    />
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
        <p className="mt-auto flex gap-2 border-t border-border pt-5 text-muted-foreground">
          <LockKeyhole aria-hidden className="mt-0.5 size-4 shrink-0" />
          Only people who can read this Room see its memory.
        </p>
      </div>
      <ConfirmDialog
        open={erasing !== null}
        onClose={() => setErasing(null)}
        title={`Delete this ${erasing ? KIND_NAMES[erasing.kind] : "item"} permanently?`}
        description="Its text is emptied in every version, for everyone in the Room. The message it came from stays in the conversation."
        confirmLabel="Delete permanently"
        submittingLabel="Deleting…"
        submittingText="Deleting…"
        submitting={erasing !== null && busy === erasing.memoryId}
        submitError={eraseError}
        onConfirm={() => {
          if (erasing === null) return;
          setBusy(erasing.memoryId);
          void eraseMemory(client, roomId, erasing.memoryId, crypto.randomUUID()).then((result) => {
            setBusy(null);
            if (result.ok) {
              setErasing(null);
              setReloads((count) => count + 1);
            } else if (result.failure === "unauthenticated") onSignedOut();
            else setEraseError(result.failure === "refused" ? result.message : memoryFailureText(result.failure));
          });
        }}
      />
    </aside>
  );
}

function MemoryRow({
  item,
  client,
  roomId,
  nameOf,
  now,
  canForget,
  busy,
  onViewMessage,
  onForget,
  onErase,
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
  onErase: () => void;
}) {
  const [history, setHistory] = useState<MemoryItem[] | "loading" | string | null>(null);
  const overdue = item.dueAt !== null && new Date(item.dueAt) < now;
  const source = item.sourceSeqs[0];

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
      <p className="text-sm leading-normal break-words">{item.statement}</p>
      <p className="text-xs text-muted-foreground">
        {item.confirmedBy && `Confirmed by ${nameOf(item.confirmedBy)} · `}
        {formatDate(new Date(item.validFrom), now)}
        {item.supersedesId && " · Replaces an earlier version"}
      </p>
      {item.retractedBy && item.retractedAt && (
        <p className="text-xs text-muted-foreground">
          Forgotten by {nameOf(item.retractedBy)} · {formatDate(new Date(item.retractedAt), now)}
        </p>
      )}
      {item.kind === "commitment" && (item.assigneeUserId || item.dueAt) && (
        <p className="flex flex-wrap items-center gap-2 text-xs">
          {item.assigneeUserId && <span>Assigned to {nameOf(item.assigneeUserId)}</span>}
          {item.dueAt && <span>Due {formatDate(new Date(item.dueAt), now)}</span>}
          {overdue && <Badge variant="accent">Still true?</Badge>}
        </p>
      )}
      <div className="flex flex-wrap gap-1">
        {source !== undefined && (
          <Button variant="ghost" size="sm" onClick={() => onViewMessage(source)}>
            View message
          </Button>
        )}
        <Button variant="ghost" size="sm" aria-expanded={history !== null} onClick={() => void toggleHistory()}>
          <History aria-hidden data-icon="inline-start" />
          History
        </Button>
        {canForget && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={onForget}>
            Forget
          </Button>
        )}
        {item.canErase && (
          <Button variant="ghost" size="sm" className="text-destructive" disabled={busy} onClick={onErase}>
            Delete permanently
          </Button>
        )}
      </div>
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
              <span className="break-words text-muted-foreground">
                {version.erased ? "Deleted permanently" : version.statement}
              </span>
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}
