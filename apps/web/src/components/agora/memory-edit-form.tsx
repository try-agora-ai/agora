import { MEMORY_STATEMENT_MAX, MEMORY_STATEMENT_MIN, type MemoryItem } from "@agora/contracts";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { ApiClient } from "@/lib/api.ts";
import { editMemory, memoryFailureText } from "@/lib/room-memory.ts";

/**
 * Launch pack: Edit an item of Room memory. The new text is a new version confirmed by who edits it, replacing the
 * old one, whose history stays (ADR-0110); the message it came from stays its source.
 */
export function MemoryEditForm({
  client,
  roomId,
  item,
  onDone,
  onCancel,
  onSignedOut,
}: {
  client: ApiClient;
  roomId: string;
  item: MemoryItem;
  onDone: () => void;
  onCancel: () => void;
  onSignedOut: () => void;
}) {
  const [statement, setStatement] = useState(item.statement);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = statement.trim();
  const valid = text.length >= MEMORY_STATEMENT_MIN && text.length <= MEMORY_STATEMENT_MAX && text !== item.statement;

  async function save() {
    setBusy(true);
    setError(null);
    const result = await editMemory(client, roomId, item, text, crypto.randomUUID());
    setBusy(false);
    if (result.ok) onDone();
    else if (result.failure === "unauthenticated") onSignedOut();
    else setError(result.failure === "refused" ? result.message : memoryFailureText(result.failure));
  }

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) void save();
      }}
    >
      <Textarea
        aria-label="Memory item"
        value={statement}
        maxLength={MEMORY_STATEMENT_MAX}
        onChange={(event) => setStatement(event.target.value)}
      />
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={busy || !valid}>
          Save
        </Button>
      </div>
    </form>
  );
}
