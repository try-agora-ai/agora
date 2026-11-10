import type { CitationStatesResponse, RoomEvent } from "@agora/contracts";
import { COLLECTION_FILES } from "./collections.ts";
import { formatDate } from "./date-format.ts";

type Citation = NonNullable<Extract<RoomEvent, { type: "message.posted" }>["payload"]["citations"]>[number];

export type Source = Citation["sourceKind"];

/** #285: what a citation is now, read apart from the log. */
export type CitationState = CitationStatesResponse["messages"][number]["citations"][number];

/**
 * A source an agent's reply cites (#250), as the screen shows it: `href` is `null` when there is nothing to open.
 * #285: `location` is where the document is, when known (for a file sent, who sent it, #298); `deleted`, that it left
 * its source, and then nothing opens.
 */
export type CitedSource = {
  number: number;
  source: Source;
  title: string;
  snippet: string;
  href: string | null;
  location: string | null;
  deleted: boolean;
  /** An anchor alone cannot reach unloaded history; memory uses the Room's history navigation. */
  onOpen?: (() => void) | undefined;
  /** #955: a file of a Collection's own folder, named "Collection files" rather than the workspace's Files. */
  inCollectionFolder?: boolean;
};

/** Where each source sits, in the words of the screen (pen.dev: Conversation / Citation card, Location). */
const SOURCE_NAMES: Record<Source, string> = {
  notion: "Notion",
  google_drive: "Google Drive",
  file: "Files",
  room_memory: "Room memory",
};

/** pen.dev: Conversation / Citation card, State=Missing: the badge of a document deleted at its source (#285). */
const DELETED_LABELS: Record<Source, string> = {
  notion: "Deleted in Notion",
  google_drive: "Deleted in Google Drive",
  file: "Deleted from Files",
  room_memory: "Memory unavailable",
};

/** The name of the citation's source: #955, "Collection files" for a file of a Collection's own folder. */
export const sourceNameOf = (cited: CitedSource) =>
  cited.inCollectionFolder === true ? COLLECTION_FILES : SOURCE_NAMES[cited.source];

/** The badge of a document deleted at its source, as `DELETED_LABELS` says it; #955, from Collection files. */
export const deletedLabelOf = (cited: CitedSource) =>
  cited.inCollectionFolder === true ? `Deleted from ${COLLECTION_FILES}` : DELETED_LABELS[cited.source];

/** "Notion · Product wiki": the source, and where the document is in it when known. */
export const locationOf = (cited: CitedSource) =>
  cited.location === null ? sourceNameOf(cited) : `${sourceNameOf(cited)} · ${cited.location}`;

const MEMORY_KIND_LABELS = {
  decision: "Decision",
  commitment: "Commitment",
  fact: "Fact",
  open_question: "Open question",
} as const;

/**
 * The sources of a reply in the order of their numbers, each once. A page opens at its source; a file sent opens
 * through the API, which checks the person reads the Room before it redirects (#250). #285: `states` says what each is
 * now; a document deleted at its source opens nothing.
 */
export function citedSources(
  roomId: string,
  seq: number,
  citations: Citation[],
  states: ReadonlyMap<number, CitationState> = new Map(),
  onViewMessage?: (seq: number) => void,
): CitedSource[] {
  const byNumber = new Map<number, CitedSource>();
  for (const citation of citations) {
    if (byNumber.has(citation.number)) continue;
    const state = states.get(citation.number);
    const deleted = state?.deletedAtSource ?? false;
    const memorySource = citation.sourceKind === "room_memory" ? citation.sources[0] : undefined;
    const href = deleted
      ? null
      : citation.sourceKind === "room_memory"
        ? memorySource
          ? `/rooms/${citation.roomId}#message-${memorySource.seq}`
          : null
        : citation.sourceKind === "file"
          ? citation.fileId === null
            ? null
            : `/api/rooms/${roomId}/messages/${seq}/citations/${citation.number}/file`
          : citation.sourceUrl;
    byNumber.set(citation.number, {
      number: citation.number,
      source: citation.sourceKind,
      title:
        citation.sourceKind === "room_memory"
          ? `${MEMORY_KIND_LABELS[citation.kind]}${citation.status === "conflicted" ? " · In dispute" : citation.status === "superseded" ? " · Previously valid" : ""}`
          : citation.title,
      snippet: citation.snippet,
      href,
      // #298: a file sent is located by who sent it.
      location:
        citation.sourceKind === "room_memory"
          ? `Message #${memorySource?.seq} · ${formatDate(new Date(memorySource?.at ?? citation.recordedAt))}`
          : (state?.location ?? (state?.uploadedBy ? `Uploaded by ${state.uploadedBy}` : null)),
      deleted,
      ...(citation.sourceKind === "room_memory" &&
      citation.roomId === roomId &&
      memorySource &&
      onViewMessage &&
      !deleted
        ? { onOpen: () => onViewMessage(memorySource.seq) }
        : {}),
      inCollectionFolder: state?.inCollectionFolder ?? false,
    });
  }
  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

/** A piece of a reply's text: plain text, or a mark (`:cite[1]`, `:cite[1,2]`) with the numbers it points at. */
export type TextPiece = { kind: "text"; text: string } | { kind: "citations"; numbers: number[]; mark: string };

// ADR-0048: the post rewrites each mark to the numbers of its citations, on one line. ADR-0067: each mark this finds
// becomes a token before the Markdown is read (`tokenized` in `message-markdown.tsx`), so no mark is ever part of a link.
const MARK = /:cite\[(\d+(?: *, *\d+)*)\]/g;

/** The text cut at each citation mark; the marks are found only by their form, never by a link in the text. */
export function piecesOf(text: string): TextPiece[] {
  const pieces: TextPiece[] = [];
  let from = 0;
  for (const match of text.matchAll(MARK)) {
    if (match.index > from) pieces.push({ kind: "text", text: text.slice(from, match.index) });
    const numbers = (match[1] ?? "").split(",").map((each) => Number(each.trim()));
    pieces.push({ kind: "citations", numbers, mark: match[0] });
    from = match.index + match[0].length;
  }
  if (from < text.length) pieces.push({ kind: "text", text: text.slice(from) });
  return pieces;
}
