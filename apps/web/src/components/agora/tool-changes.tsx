import type { ToolOperationChangesResponse } from "@agora/contracts";
import { useCallback, useState } from "react";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchToolChanges } from "@/lib/api.ts";
import { formatDateTime } from "@/lib/date-format.ts";
import { LibraryEmpty } from "./library-empty.tsx";
import { LoadError } from "./load-error.tsx";

type Change = ToolOperationChangesResponse["changes"][number];
type State = NonNullable<Change["after"]>;

const ACCESS: Record<State["access"], string> = { read: "Read", write: "Write", sensitive: "Sensitive", off: "Off" };
const CHANGE: Record<Change["change"], string> = { added: "Added", changed: "Changed", removed: "Removed" };

/**
 * #1407: the reading of a Tool's Changes, once `enabled` (the tab was opened); `changes` is `null` until it is read.
 */
export function useToolChanges(
  client: ApiClient,
  toolId: string,
  enabled: boolean,
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string,
  onSignedOut: () => void,
) {
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchToolChanges(client, toolId, signal), [client, toolId]),
    (result) => {
      if (result.ok) {
        setChanges(result.value.changes);
        setError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    },
    enabled,
  );
  return { changes, error, pending: reading.pending, retry: reading.retry };
}

const describe = (state: State) => state.description ?? "No description";

/** #1407: the schema as the Owner reads it; two schemas that differ only in the order of keys read apart, rarely. */
const schemaText = (state: State) => JSON.stringify(state.inputSchema, null, 2);

/**
 * #1407 (ADR-0063, amended): what Agora's daily reading of the server changed in the Tool's operations, the most recent
 * first: an operation it started offering, one whose description or schema changed, with how it was before and after,
 * and one it stopped offering.
 */
export function ToolChanges({ reading }: { reading: ReturnType<typeof useToolChanges> }) {
  const { changes, error, pending, retry } = reading;
  return (
    <div className="flex flex-col gap-3">
      {error !== null && <LoadError message={error} pending={pending} onRetry={retry} />}
      {changes?.length === 0 && (
        <LibraryEmpty
          title="No changes yet"
          description="Agora reads the server's operations once a day. What it adds, changes or stops offering shows here."
        />
      )}
      {changes !== null && changes.length > 0 && (
        <ul aria-label="Changes to the operations" className="flex flex-col border-t border-border">
          {changes.map((change, index) => (
            <li
              key={`${change.at}-${change.operation}-${index}`}
              className="flex flex-col gap-1 border-b border-border px-4 py-3 text-sm"
            >
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-mono font-medium wrap-anywhere">{change.operation}</span>
                <span className="text-xs text-muted-foreground">{`${CHANGE[change.change]} · ${formatDateTime(new Date(change.at))}`}</span>
              </div>
              {change.change === "added" && change.after && (
                <p className="text-13 leading-5 text-muted-foreground">
                  {describe(change.after)}
                  <span className="block text-xs">{ACCESS[change.after.access]}</span>
                </p>
              )}
              {change.change === "changed" && change.before && change.after && (
                <>
                  <p className="text-13 leading-5 text-muted-foreground">{`Before: ${describe(change.before)} · ${ACCESS[change.before.access]}`}</p>
                  <p className="text-13 leading-5">{`After: ${describe(change.after)} · ${ACCESS[change.after.access]}`}</p>
                  {schemaText(change.before) !== schemaText(change.after) && (
                    <details className="text-13 leading-5">
                      <summary className="cursor-pointer text-muted-foreground">Input schema changed</summary>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        {(
                          [
                            ["before", change.before],
                            ["after", change.after],
                          ] as const
                        ).map(([side, state]) => (
                          <figure key={side} aria-label={`Input schema ${side}`} className="flex flex-col gap-1">
                            <figcaption className="text-xs text-muted-foreground">
                              {side === "before" ? "Before" : "After"}
                            </figcaption>
                            <pre className="overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs">
                              {schemaText(state)}
                            </pre>
                          </figure>
                        ))}
                      </div>
                    </details>
                  )}
                </>
              )}
              {change.change === "removed" && change.before && (
                <p className="text-13 leading-5 text-muted-foreground">{describe(change.before)}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
