import type { MemoryItem } from "@agora/contracts";
import { BookmarkCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ApiClient } from "@/lib/api.ts";
import { fetchMemoryHistory, forgetMemory, memoryFailureText } from "@/lib/room-memory.ts";
import { MemoryEditForm } from "./memory-edit-form.tsx";

const SHORT = 90;
const short = (text: string) => (text.length > SHORT ? `${text.slice(0, SHORT - 1)}…` : text);

type Load =
  | { state: "loading" }
  | { state: "gone" }
  | { state: "failed" }
  | { state: "loaded"; item: MemoryItem; head: MemoryItem };

/**
 * Launch pack: the compact "Memory updated" card for an item the Room's maintainer admitted. The event carries only
 * the id (ADR-0116), so the card reads the item as the reader may read it. Undo invalidates it as of now, with who and
 * why, as a new fact; Edit writes a new version. Neither touches the Room's log.
 */
export function MemoryUpdateCard({
  client,
  roomId,
  memoryId,
  canChange,
  nameOf,
  onSignedOut,
}: {
  client: ApiClient;
  roomId: string;
  memoryId: string;
  canChange: boolean;
  nameOf: (userId: string) => string;
  onSignedOut: () => void;
}) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [reloads, setReloads] = useState(0);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void reloads;
    let current = true;
    void fetchMemoryHistory(client, roomId, memoryId).then((result) => {
      if (!current) return;
      if (result.ok) {
        const item = result.value.items.find((version) => version.memoryId === memoryId);
        const head = result.value.items[0];
        setLoad(item && head && !item.erased ? { state: "loaded", item, head } : { state: "gone" });
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setLoad(result.failure === "not_found" ? { state: "gone" } : { state: "failed" });
    });
    return () => {
      current = false;
    };
  }, [client, roomId, memoryId, reloads, onSignedOut]);

  async function undo(item: MemoryItem) {
    setBusy(true);
    setError(null);
    const result = await forgetMemory(client, roomId, item.memoryId, crypto.randomUUID(), { reason: "undo" });
    setBusy(false);
    if (result.ok) setReloads((count) => count + 1);
    else if (result.failure === "unauthenticated") onSignedOut();
    else setError(result.failure === "refused" ? result.message : memoryFailureText(result.failure));
  }

  if (load.state === "loading") return null;
  const body = () => {
    if (load.state === "gone") return <p className="text-muted-foreground">Memory updated · no longer available</p>;
    if (load.state === "failed") return <p className="text-muted-foreground">Memory updated</p>;
    const { item, head } = load;
    const current = head.memoryId === item.memoryId;
    return (
      <>
        <p className="min-w-0 break-words">
          <span className="font-medium">Memory updated:</span> {short(item.statement)}
        </p>
        {item.status === "retracted" && (
          <p className="text-xs text-muted-foreground">
            {item.retractedReason === "undo" ? "Undone" : "Forgotten"}
            {item.retractedBy && ` by ${nameOf(item.retractedBy)}`}
          </p>
        )}
        {!current && head.status !== "retracted" && !head.erased && (
          <p className="text-xs text-muted-foreground">Edited since: {short(head.statement)}</p>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {editing ? (
          <MemoryEditForm
            client={client}
            roomId={roomId}
            item={item}
            onSignedOut={onSignedOut}
            onCancel={() => setEditing(false)}
            onDone={() => {
              setEditing(false);
              setReloads((count) => count + 1);
            }}
          />
        ) : (
          canChange &&
          current &&
          item.status === "active" && (
            <div className="flex gap-1">
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void undo(item)}>
                Undo
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(true)}>
                Edit
              </Button>
            </div>
          )
        )}
      </>
    );
  };
  return (
    <section
      aria-label="Memory updated"
      className="mx-auto my-1 flex w-full max-w-140 gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-13 leading-normal"
    >
      <BookmarkCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">{body()}</div>
    </section>
  );
}
