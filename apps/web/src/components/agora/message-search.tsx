import type { MessageSearchResponse } from "@agora/contracts";
import { MessageSquare, Search } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { type ApiClient, fetchMessageSearch } from "@/lib/api.ts";
import { formatDateTime } from "@/lib/date-format.ts";
import { plainPreview } from "@/lib/plain-preview.ts";
import { cn } from "@/lib/utils.ts";

// As Work's search (#651): the search waits for a pause in the typing, and for a query the API takes.
const PAUSE_MS = 250;
const MIN_QUERY = 2;

const AUTHORS = [
  { value: "", label: "Anyone" },
  { value: "is:person", label: "People" },
  { value: "is:agent", label: "Agents" },
] as const;

/** The query with the author filter of the chips in place of any typed one. */
export function withAuthorFilter(query: string, filter: string): string {
  const rest = query
    .replace(/(^|\s)is:(agent|person|user)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return filter === "" ? rest : `${rest} ${filter}`.trim();
}

const authorFilterOf = (query: string) =>
  /(^|\s)is:agent\b/i.test(query) ? "is:agent" : /(^|\s)is:(person|user)\b/i.test(query) ? "is:person" : "";

/**
 * ADR-0125: the search of messages, over the Rooms the person reads: words (a phrase in quotes, `or`, `-` to leave a
 * word out) and filters (`from:`, `in:`, `after:`, `before:`, `on:`, and People or Agents). Each result opens its Room.
 */
export function MessageSearch({
  client,
  initialQuery = "",
  onOpenRoom,
  onSignedOut,
}: {
  client: ApiClient;
  initialQuery?: string;
  onOpenRoom: (roomId: string) => void;
  onSignedOut: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<MessageSearchResponse | "failed" | null>(null);
  const term = query.trim();
  const active = term.length >= MIN_QUERY;
  const hintId = useId();

  useEffect(() => {
    setResults(null);
    if (!active) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetchMessageSearch(client, term, controller.signal).then((result) => {
        if (controller.signal.aborted) return;
        if (result.ok) setResults(result.value);
        else if (result.failure === "unauthenticated") onSignedOut();
        else setResults("failed");
      });
    }, PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, term, active, onSignedOut]);

  const author = authorFilterOf(query);
  const found = results !== null && results !== "failed" ? results.messages : null;
  return (
    // `data-editor`: a move to this page puts the focus in the field, not on the page's title (usePageFocus, #475).
    <div data-editor className="flex flex-col gap-4">
      <div className="flex h-10 items-center gap-3 rounded-md border border-input px-3 focus-within:outline-2 focus-within:outline-ring">
        <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <input
          type="search"
          aria-label="Search messages"
          aria-describedby={hintId}
          // biome-ignore lint/a11y/noAutofocus: the page exists to type a search; its field is where the person goes.
          autoFocus
          placeholder="Search messages…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-sm leading-normal outline-none [&::-webkit-search-cancel-button]:hidden"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <fieldset className="flex gap-1">
          <legend className="sr-only">Written by</legend>
          {AUTHORS.map((each) => (
            <Button
              key={each.label}
              type="button"
              size="sm"
              variant={author === each.value ? "secondary" : "ghost"}
              aria-pressed={author === each.value}
              onClick={() => setQuery(withAuthorFilter(query, each.value))}
            >
              {each.label}
            </Button>
          ))}
        </fieldset>
        <p id={hintId} className="text-xs leading-normal text-muted-foreground">
          Filters: from:name, in:room, after:2026-11-01, before:2026-11-13, on:2026-11-12. "Exact phrase", -word.
        </p>
      </div>
      <p role="status" className="text-xs leading-normal text-muted-foreground">
        {!active
          ? ""
          : results === null
            ? "Searching…"
            : found === null
              ? ""
              : `${found.length === 0 ? "No" : found.length} result${found.length === 1 ? "" : "s"}`}
      </p>
      {results === "failed" && (
        <p role="alert" className="text-13 leading-normal">
          Couldn't search. Try again.
        </p>
      )}
      {found !== null && found.length === 0 && (
        <p className="text-13 leading-normal text-muted-foreground">{`No messages match “${term}” in the Rooms you're in.`}</p>
      )}
      {found !== null && found.length > 0 && (
        <ul aria-label="Messages found" className="flex flex-col">
          {found.map((message) => (
            <li key={`${message.roomId}:${message.seq}`}>
              <button
                type="button"
                onClick={() => onOpenRoom(message.roomId)}
                className={cn(
                  "flex w-full items-start gap-3 rounded-md px-3 py-2 text-left text-13 leading-5 hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                )}
              >
                <MessageSquare aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium break-words">#{message.roomName}</span>
                    {message.roomArchived && <Badge variant="outline">Archived</Badge>}
                    <span className="text-11 leading-4 text-muted-foreground">
                      {message.author.name}
                      {message.author.type === "agent" ? " · agent" : ""} ·{" "}
                      {formatDateTime(new Date(message.createdAt))}
                    </span>
                  </span>
                  <span className="line-clamp-3 text-xs leading-normal break-words">
                    {plainPreview(message.snippet)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
