import { countText } from "@/lib/connections.ts";
import { SyncBadge, type SyncState } from "./connection-row.tsx";

type Props = {
  /** pen.dev: State=Syncing|Synced|Sync error|Needs reconnecting; `null` before the first sync, which has no badge. */
  state: Exclude<SyncState, "connecting"> | null;
  /** When it started, or when it last ended. */
  line: string;
  documents: number;
  truncated: number;
  skipped: number;
};

/**
 * pen.dev: Library / Sync summary (State=Syncing|Synced|Sync error|Needs reconnecting),
 * design/240-library-connections. How the last sync of a Connection went, with the counts the epic asks for (#2):
 * synced, cut at the text limit, and skipped for their type or size.
 */
export function SyncSummary({ state, line, documents, truncated, skipped }: Props) {
  const counts = [
    [documents, "documents synced"],
    [truncated, "cut at the text limit"],
    [skipped, "skipped for their type or size"],
  ] as const;
  return (
    <section aria-label="Sync" className="flex flex-col gap-4 rounded-lg border border-border p-5">
      <div className="flex items-center gap-3">
        {state !== null && <SyncBadge state={state} />}
        <p className="text-13 leading-5 text-muted-foreground">{line}</p>
      </div>
      <ul className="flex gap-4">
        {counts.map(([value, label]) => (
          <li key={label} className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-26 leading-display font-semibold">{countText(value)}</span>
            <span className="text-13 leading-5 text-muted-foreground">{label}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
