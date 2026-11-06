import type { ConnectionDocumentListResponse } from "@agora/contracts";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useReadSignal } from "@/hooks/use-read-signal.ts";
import { type ApiClient, type ApiFailure, fetchConnectionDocuments } from "@/lib/api.ts";
import { countText } from "@/lib/connections.ts";
import { isImageName } from "@/lib/library-files.ts";
import { DocumentRow } from "./document-row.tsx";

type Listed = ConnectionDocumentListResponse["documents"][number];

// The first page shows a few, as the design's page of a Connection; "Show all" reads the rest in pages of the most
// the API gives.
const FIRST_PAGE = 3;
const NEXT_PAGE = 50;

const KIND_WORDS: Record<string, string> = {
  page: "Page",
  database: "Database",
  file: "File",
  folder: "Folder",
  shared_drive: "Shared drive",
};

const extensionOf = (name: string) => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();

/** "Page in Meeting notes": what the document is and where it sits, as the Core names them. */
const placeOf = (document: Listed) => {
  const kind = KIND_WORDS[document.kind] ?? "Document";
  return document.parentTitle === null ? kind : `${kind} in ${document.parentTitle}`;
};

function rowOf(document: Listed) {
  const name = document.title ?? "Untitled";
  const extension = extensionOf(name);
  const kind = isImageName(name) ? "image" : extension === "csv" ? "csv" : extension === "pptx" ? "pptx" : "text";
  const common = { name, meta: placeOf(document), kind } as const;
  switch (document.reason) {
    case "cut":
      return (
        <DocumentRow
          key={document.id}
          {...common}
          state="cut"
          detail="Over the text limit: only the start of its text is searchable."
        />
      );
    case "too_large":
      return <DocumentRow key={document.id} {...common} state="skipped" detail="Over 50 MB, the limit for a file." />;
    case "unsupported_type":
      return (
        <DocumentRow
          key={document.id}
          {...common}
          state="skipped"
          detail={isImageName(name) ? "Images aren't supported." : "Its type isn't supported."}
        />
      );
  }
}

type Props = {
  client: ApiClient;
  connectionId: string;
  /** The documents cut at the text limit, or the files the sync skipped. */
  list: "cut" | "skipped";
  /** How many the sync counts: the list is read again when it changes. */
  total: number;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
};

/**
 * #298: the documents of a Connection cut at the text limit, or the files its sync skipped, each with where it sits and
 * why (design/240-library-connections, decision 3), a few first and the rest by "Show all". Never their text.
 */
export function ConnectionDocuments({ client, connectionId, list, total, failureText, onSignedOut }: Props) {
  const readSignal = useReadSignal(client, `${connectionId}:${list}:${total}`);
  const [documents, setDocuments] = useState<Listed[] | null>(null);
  // A cursor holds only in the generation whose first page gave it.
  const [next, setNext] = useState<{ cursor: string; generation: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  // While the first page of a newer generation loads, the cursor shown is an older one's.
  const [loading, setLoading] = useState(false);
  // Each reading of the first page starts a generation: a page of "Show all" asked in an older one, or with an older
  // one's cursor, would add documents the list may no longer have, so it is not asked or is dropped.
  const generation = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    if (total === 0) return;
    const started = ++generation.current;
    setReading(false);
    setLoading(true);
    let current = true;
    void fetchConnectionDocuments(client, connectionId, { list, limit: FIRST_PAGE }, controller.signal).then(
      (result) => {
        if (!current) return;
        setLoading(false);
        if (result.ok) {
          setDocuments(result.value.documents);
          setNext(result.value.nextCursor === null ? null : { cursor: result.value.nextCursor, generation: started });
          setError(null);
          return;
        }
        setNext(null);
        if (result.failure === "unauthenticated") onSignedOut();
        else setError(result.failure === "refused" ? "Couldn't read this list." : failureText(result.failure));
      },
    );
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, connectionId, list, total, failureText, onSignedOut]);

  if (total === 0) return null;

  async function readMore({ cursor, generation: asked }: { cursor: string; generation: number }) {
    if (asked !== generation.current) return;
    setReading(true);
    const result = await fetchConnectionDocuments(
      client,
      connectionId,
      { list, after: cursor, limit: NEXT_PAGE },
      readSignal(),
    );
    if (asked !== generation.current) return;
    setReading(false);
    if (result.ok) {
      setDocuments((shown) => [...(shown ?? []), ...result.value.documents]);
      setNext(result.value.nextCursor === null ? null : { cursor: result.value.nextCursor, generation: asked });
    } else if (result.failure === "unauthenticated") onSignedOut();
    else setError(result.failure === "refused" ? "Couldn't read this list." : failureText(result.failure));
  }

  const label = list === "cut" ? "Cut at the text limit" : "Skipped";
  const expanded = (documents?.length ?? 0) > FIRST_PAGE;
  return (
    <section aria-label={label} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-sm leading-normal font-semibold">{`${label} · ${countText(total)}`}</h2>
        {next !== null && (
          <Button
            variant="link"
            disabled={reading || loading}
            onClick={() => void readMore(next)}
            className="h-auto p-0 text-13 text-primary"
          >
            {expanded ? "Show more" : `Show all ${countText(total)}`}
          </Button>
        )}
      </div>
      {error !== null && (
        <p role="alert" className="text-13 leading-5 text-destructive">
          {error}
        </p>
      )}
      {documents !== null && documents.length > 0 && (
        <ul aria-label={label} className="@container flex flex-col rounded-lg border border-border p-1">
          {documents.map(rowOf)}
        </ul>
      )}
    </section>
  );
}
