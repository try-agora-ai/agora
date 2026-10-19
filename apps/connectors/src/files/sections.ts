import type { CoreUpsertRequest } from "../ports/core-client.ts";

type Section = CoreUpsertRequest["sections"][number];

// ATX headings only (`# Title`, up to six); a setext heading (a line of `===` under the text) stays text, as in a
// first cut that the Core's chunking does not need to be exact for.
const HEADING = /^(#{1,6})(?:[ \t]|$)/;
const FENCE = /^ {0,3}(```|~~~)/;

/** The blank lines around a section's text say nothing; the text's own spaces stay. */
const trimLines = (lines: string[]): string => lines.join("\n").replace(/^\n+|\n+$/g, "");

/**
 * The flat list of sections the Core builds its tree from (ADR-0042): a Markdown heading opens a section at its level,
 * and the text before the first heading is the root's. A text file is one section.
 */
export function sectionsOf(kind: "md" | "txt", text: string): Section[] {
  if (text === "") return [];
  if (kind === "txt") return [{ level: 0, content: text }];

  const sections: Section[] = [];
  let current: { level: number; prefix?: string; lines: string[] } = { level: 0, lines: [] };
  const close = () => {
    const content = trimLines(current.lines);
    // The root without text before the first heading is not a section; a heading without text still is.
    if (current.prefix === undefined && content === "") return;
    sections.push(
      current.prefix === undefined ? { level: 0, content } : { level: current.level, prefix: current.prefix, content },
    );
  };

  let fenced = false;
  for (const line of text.split(/\r?\n/)) {
    if (FENCE.test(line)) fenced = !fenced;
    const heading = fenced ? null : HEADING.exec(line);
    if (heading?.[1] === undefined) {
      current.lines.push(line);
      continue;
    }
    close();
    current = { level: heading[1].length, prefix: line.trimEnd(), lines: [] };
  }
  close();
  return sections;
}
