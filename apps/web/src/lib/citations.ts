import type { RoomEvent } from "@agora/contracts";

type Citation = NonNullable<Extract<RoomEvent, { type: "message.posted" }>["payload"]["citations"]>[number];

export type Source = Citation["sourceKind"];

/** A source an agent's reply cites (#250), as the screen shows it: `href` is `null` when there is nothing to open. */
export type CitedSource = { number: number; source: Source; title: string; snippet: string; href: string | null };

/** Where each source sits, in the words of the screen (pen.dev: Conversation / Citation card, Location). */
export const SOURCE_NAMES: Record<Source, string> = { notion: "Notion", google_drive: "Google Drive", file: "Files" };

/**
 * The sources of a reply in the order of their numbers, each once. A page opens at its source; a file sent opens
 * through the API, which checks the person reads the Room before it redirects (#250).
 */
export function citedSources(roomId: string, seq: number, citations: Citation[]): CitedSource[] {
  const byNumber = new Map<number, CitedSource>();
  for (const citation of citations) {
    if (byNumber.has(citation.number)) continue;
    const href =
      citation.sourceKind === "file"
        ? citation.fileId === null
          ? null
          : `/api/rooms/${roomId}/messages/${seq}/citations/${citation.number}/file`
        : citation.sourceUrl;
    byNumber.set(citation.number, {
      number: citation.number,
      source: citation.sourceKind,
      title: citation.title,
      snippet: citation.snippet,
      href,
    });
  }
  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

/** A piece of a reply's text: plain text, or a mark (`:cite[1]`, `:cite[1,2]`) with the numbers it points at. */
export type TextPiece = { kind: "text"; text: string } | { kind: "citations"; numbers: number[]; mark: string };

// ADR-0048: the post rewrites each mark to the numbers of its citations.
const MARK = /:cite\[(\d+(?:\s*,\s*\d+)*)\]/g;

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
