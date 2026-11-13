/**
 * The text of a message as a one-line preview: what a person reads, without the Markdown the Room renders. The server
 * cuts the snippets, so a mark the cut left open goes too. Lines are joined by a space.
 */
export function plainPreview(markdown: string): string {
  return (
    markdown
      .split("\n")
      // A fence line goes; the code inside reads as text.
      .filter((line) => !/^\s*(```|~~~)/.test(line))
      // A rule, or the separator row of a table.
      .filter((line) => !/^\s*([-*_]\s*){3,}$/.test(line) && !/^[\s|:-]*-{3,}[\s|:-]*$/.test(line))
      .map((line) =>
        line
          .replace(/^\s*(>\s*)+/, "")
          .replace(/^\s*#{1,6}\s+/, "")
          .replace(/^\s*([-*+]|\d+[.)])\s+/, "")
          .replace(/^\s*\[[ xX]\]\s+/, ""),
      )
      .join(" ")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/`/g, "")
      .replace(/\*{2,3}|~~/g, "")
      // A single * or _ only at a word's edge, so `snake_case` and `2 * 3` stay as written.
      .replace(/(^|[^\w*])[*_]+(?=[^\s*_])/g, "$1")
      .replace(/(?<=[^\s*_])[*_]+(?=[^\w*]|$)/g, "")
      .replace(/\s*\|\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}
