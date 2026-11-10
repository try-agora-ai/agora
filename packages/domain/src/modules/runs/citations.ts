import type { RoomMemorySource } from "../memory/index.ts";
import type { MessageCitation } from "../rooms/index.ts";

// #250, D15 of epic #2: the model marks what it cites with the short refs the server gave each chunk, as Dust's
// `:cite[ref]`; the reply posted keeps the mark pointing at a number, and only refs this run received are cited.

/**
 * A chunk the run's search gave the model, under the short ref the server gave it, unique in the run. Plain values:
 * the run keeps it in its workflow until the post.
 */
export type LibrarySource = {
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
  /**
   * #307, G2: the Room's Collections that covered the chunk at the version of the generation that received it. Absent
   * in the sources of a reply generated before #307, which a post scheduled then may still carry.
   */
  collectionIds?: string[];
  /**
   * #308, G4: the nodes the document descends from, itself first, as the Core returned them: what the post checks the
   * citation against the Room's slices with. Absent in the sources of a reply generated before #308.
   */
  parents?: string[];
};

export type RetrievedSource = LibrarySource | (RoomMemorySource & { ref: string });

/**
 * #307: the Collections the cited `sources` came from, sorted and each once: the run's origins, written with its post.
 * Null when a source has no label, one generated before #307, so the origins are not known.
 */
export function originsOf(sources: RetrievedSource[]): string[] | null {
  const library = sources.filter((source) => source.sourceKind !== "room_memory");
  if (library.some((source) => source.collectionIds === undefined)) return null;
  return [...new Set(library.flatMap((source) => source.collectionIds ?? []))].sort();
}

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
        // #307: the Collections a chunk came from stay on the run, not in the Room's event; #308: its parents too.
        if (source.sourceKind === "room_memory") {
          const { ref: _ref, ...memory } = source;
          citations.push({ number, ...memory });
        } else {
          const { ref: _ref, collectionIds: _collectionIds, parents: _parents, ...rest } = source;
          citations.push({ number, ...rest });
        }
      }
      if (!kept.includes(number)) kept.push(number);
    }
    return kept.length === 0 ? "" : `${space}:cite[${kept.join(",")}]`;
  });
  return { text: cited, citations, dropped };
}
