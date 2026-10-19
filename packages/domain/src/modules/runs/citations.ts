import type { MessageCitation } from "../rooms/index.ts";

// #250, D15 of epic #2: the model marks what it cites with the short refs the server gave each chunk, as Dust's
// `:cite[ref]`; the reply posted keeps the mark pointing at a number, and only refs this run received are cited.

/**
 * A chunk the run's search gave the model, under the short ref the server gave it, unique in the run. Plain values:
 * the run keeps it in its workflow until the post.
 */
export type RetrievedSource = {
  ref: string;
  sourceKind: "notion" | "google_drive" | "file";
  title: string;
  /** The document's address at its source; none for a file sent, which opens through the API (`fileId`). */
  sourceUrl: string | null;
  fileId: string | null;
  /** The chunk the search returned: what the person reads over the citation. */
  snippet: string;
  documentId: string;
  dataSourceId: string;
};

/** One mark: one ref, or several split by commas. A space before it goes with it when the whole mark goes. */
const MARK = /([ \t]*):cite\[([^\]\n]*)\]/g;

const refsOf = (inside: string) => inside.split(",").flatMap((ref) => (ref.trim() === "" ? [] : [ref.trim()]));

/** The refs of `received` that the text marks, each once: what the run keeps of its searches for the post. */
export function markedSources(text: string, received: RetrievedSource[]): RetrievedSource[] {
  const marked = new Set([...text.matchAll(MARK)].flatMap((match) => refsOf(match[2] ?? "")));
  return received.filter((source) => marked.has(source.ref));
}

/**
 * The text with each mark pointing at the numbers of its citations, and the citations. A ref the run did not receive
 * is dropped, and a mark left with no ref leaves the text; `dropped` counts the refs dropped.
 */
export function citeSources(
  text: string,
  received: RetrievedSource[],
): { text: string; citations: MessageCitation[]; dropped: number } {
  const byRef = new Map(received.map((source) => [source.ref, source]));
  const numbers = new Map<string, number>();
  const citations: MessageCitation[] = [];
  let dropped = 0;
  const cited = text.replace(MARK, (_mark, space: string, inside: string) => {
    const kept: number[] = [];
    for (const ref of refsOf(inside)) {
      const source = byRef.get(ref);
      if (!source) {
        dropped += 1;
        continue;
      }
      let number = numbers.get(ref);
      if (number === undefined) {
        number = citations.length + 1;
        numbers.set(ref, number);
        const { ref: _ref, ...rest } = source;
        citations.push({ number, ...rest });
      }
      if (!kept.includes(number)) kept.push(number);
    }
    return kept.length === 0 ? "" : `${space}:cite[${kept.join(",")}]`;
  });
  return { text: cited, citations, dropped };
}
