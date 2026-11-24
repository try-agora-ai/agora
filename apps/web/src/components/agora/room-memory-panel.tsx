import type { MemoryItem, MemoryKind, RoomEvent, RoomMemoryResponse } from "@agora/contracts";
import { LockKeyhole } from "lucide-react";
import { type KeyboardEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import type { ApiClient } from "@/lib/api.ts";
import {
  contestMemory,
  eraseMemory,
  fetchRoomMemory,
  forgetMemory,
  type MemoryChangeResult,
  memoryFailureText,
  setRoomMemory,
} from "@/lib/room-memory.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { LoadError } from "./load-error.tsx";
import { Notice } from "./notice.tsx";
import { MemoryRow } from "./room-memory-row.tsx";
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
  onSignedOut: () => void;
  /** The day the panel compares deadlines with; now by default. */
  now?: Date;
};

type Load =
  | { state: "loading" }
  | { state: "failed"; message: string }
  | { state: "loaded"; memory: RoomMemoryResponse };

/** ADR-0116: source-backed Room memory with read-only history and exception controls. */
export function RoomMemoryPanel({
  client,
  roomId,
  events,
  nameOf,
  onClose,
  onViewMessage,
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
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setLoad({ state: "failed", message: "Could not load Room memory." });
    });
    return () => controller.abort();
  }, [client, roomId, lastChange, reloads, onSignedOut]);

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
      data-scale="interface"
      // #1310: 96 units of the interface role, 432 px: the 400 of #846 a type step up, short of stealing the conversation.
      className="flex h-svh w-96 max-w-full shrink-0 max-xl:absolute max-xl:inset-0 max-xl:z-30 max-xl:w-full flex-col overflow-y-auto border-l border-border bg-muted text-13 leading-normal"
    >
      <div className="sticky top-0 z-30 bg-muted">
        <SidePanelHeader title="Room memory" onClose={onClose} />
      </div>
      <div className="flex flex-1 flex-col gap-5 px-5 pb-5">
        {load.state === "loading" && (
          <div role="status" aria-label="Loading Room memory" className="flex flex-col gap-3">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}
        {load.state === "failed" && (
          <LoadError message={load.message} onRetry={() => setReloads((count) => count + 1)} />
        )}
        {memory && (
          <>
            {!memory.enabled && (
              <Notice variant="info" label="Memory is off">
                {memory.workspaceEnabled === false
                  ? "Memory is off for this workspace. Its items stay here, read-only, and agents don't use them."
                  : "Memory is off. Its items stay here, read-only, and agents don't use them."}
              </Notice>
            )}
            <section aria-label="Coverage" className="flex flex-col gap-1 text-xs text-muted-foreground">
              <h3 className="text-sm font-semibold text-foreground">Coverage</h3>
              {memory.coverage?.latestEvidenceSeq != null && (
                <p>{`Latest source: message #${memory.coverage.latestEvidenceSeq}`}</p>
              )}
              <p>
                {memory.coverage?.processedThroughSeq != null
                  ? `Covers through message #${memory.coverage.processedThroughSeq}.`
                  : "Conversation coverage has not been published yet."}
              </p>
            </section>
            {memory.continuity && (
              <section aria-label="Continuity" className="flex flex-col gap-1 text-sm">
                <h3 className="font-semibold">Continuity</h3>
                {memory.continuity.summary && (
                  <p className="whitespace-pre-wrap break-words">{memory.continuity.summary}</p>
                )}
                {memory.continuity.pending && (
                  <p className="text-xs text-muted-foreground">New messages are waiting for the next update.</p>
                )}
              </section>
            )}
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            {memory.items.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>Nothing here yet.</EmptyTitle>
                  <EmptyDescription>
                    Decisions, commitments, facts and open questions appear here with their sources.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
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
                            key={`${item.memoryId}:${item.status}:${item.canErase}:${memory.canChange}:${item.erased}`}
                            item={item}
                            client={client}
                            roomId={roomId}
                            nameOf={nameOf}
                            now={now}
                            canForget={memory.canChange}
                            busy={busy === item.memoryId}
                            onViewMessage={onViewMessage}
                            onContest={() =>
                              void act(item.memoryId, () =>
                                contestMemory(client, roomId, item.memoryId, crypto.randomUUID()),
                              )
                            }
                            onForget={() =>
                              void act(item.memoryId, () =>
                                forgetMemory(client, roomId, item.memoryId, crypto.randomUUID()),
                              )
                            }
                            onInvalidate={() =>
                              void act(item.memoryId, () =>
                                forgetMemory(client, roomId, item.memoryId, crypto.randomUUID(), {
                                  reason: "outdated",
                                }),
                              )
                            }
                            onChanged={() => setReloads((count) => count + 1)}
                            onSignedOut={onSignedOut}
                            onErase={(target) => {
                              setEraseError(null);
                              setErasing(target);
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
                      key={`${item.memoryId}:${item.status}:${item.canErase}:${memory.canChange}:${item.erased}`}
                      item={item}
                      client={client}
                      roomId={roomId}
                      nameOf={nameOf}
                      now={now}
                      canForget={false}
                      busy={busy === item.memoryId}
                      onViewMessage={onViewMessage}
                      onContest={() => undefined}
                      onForget={() => undefined}
                      onErase={(target) => {
                        setEraseError(null);
                        setErasing(target);
                      }}
                    />
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
        {memory?.canManage && (
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            disabled={busy === "settings"}
            onClick={() =>
              void act("settings", () => setRoomMemory(client, roomId, !(memory.roomEnabled ?? memory.enabled)))
            }
          >
            {(memory.roomEnabled ?? memory.enabled) ? "Turn memory off" : "Turn memory on"}
          </Button>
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
