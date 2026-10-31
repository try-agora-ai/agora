import { Archive } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

type Props = {
  /** Whether the person may restore the Room: an active admin of it (#439). */
  canRestore: boolean;
  /** "Restore Room" is on its way. */
  restoring: boolean;
  /** Why the last restore did not go through, in place of the read-only line. */
  error: string | null;
  onRestore: () => void;
  /** What the person was writing when the Room was archived, or sent and refused for it: never lost (#441). */
  kept: string | null;
};

/** What the band keeps once `text` is left unsent too: each text apart, in the order they were left. */
export const keptWith = (kept: string | null, text: string) => (kept === null ? text : `${kept}\n\n${text}`);

/**
 * #441, after the Read-only bar (#21) and the Dust's read-only conversation: in place of the composer of an archived
 * Room. Everyone reads it as it was; an admin restores it. What the person was writing stays here, to copy.
 */
export function ArchivedBar({ canRestore, restoring, error, onRestore, kept }: Props) {
  return (
    <section
      aria-label="Archived"
      className="flex flex-col gap-2 rounded-[var(--composer-radius)] border border-border bg-card py-2 pr-2 pl-4"
    >
      <div className="flex items-center gap-2">
        <Archive aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="text-13 font-medium text-foreground">Archived</span>
        <span aria-hidden className="text-13 text-muted-foreground">
          ·
        </span>
        {error !== null ? (
          <span role="alert" className="min-w-0 flex-1 text-13 leading-normal text-destructive">
            {error}
          </span>
        ) : (
          <span className="min-w-0 flex-1 text-13 leading-normal text-muted-foreground">
            This Room is read-only. Nothing in it was deleted.
          </span>
        )}
        {canRestore && (
          <Button onClick={onRestore} disabled={restoring}>
            {restoring ? (
              <>
                <Spinner aria-hidden />
                Restoring…
              </>
            ) : (
              "Restore Room"
            )}
          </Button>
        )}
      </div>
      {kept !== null && (
        <div className="flex flex-col gap-1 pr-2 pb-1">
          <p role="alert" className="text-13 leading-normal text-muted-foreground">
            Your message wasn't sent because the Room was archived. Copy it to keep it.
          </p>
          <Textarea readOnly aria-label="Your unsent message" value={kept} className="min-h-16 resize-none text-13" />
        </div>
      )}
    </section>
  );
}
