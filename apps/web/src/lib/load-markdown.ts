import type { Root } from "mdast";

export type ParseMarkdown = (markdown: string) => Root;

let parse: ParseMarkdown | null = null;
let loading: Promise<ParseMarkdown | null> | null = null;

/** The Markdown parser once it is in, or `null`. */
export const loadedMarkdown = () => parse;

/**
 * #457: the parser is a chunk of its own (`parse-markdown.ts`), downloaded once. Work starts it as it opens, and a Room
 * shows its history only once it is in (`use-room-log.ts`), so a reply never changes height on screen when it gets
 * formatted. A download that fails resolves `null`, and the next call tries again.
 */
export function loadMarkdown(): Promise<ParseMarkdown | null> {
  loading ??= import("./parse-markdown.ts").then(
    (module) => {
      parse = module.parseMarkdown;
      return parse;
    },
    () => {
      loading = null;
      return null;
    },
  );
  return loading;
}
