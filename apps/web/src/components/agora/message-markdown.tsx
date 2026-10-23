import type { Nodes, RootContent, Table } from "mdast";
import { fromMarkdown, type Options } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { type ReactNode, useMemo } from "react";
import { Separator } from "@/components/ui/separator";
import { type CitedSource, piecesOf } from "@/lib/citations.ts";
import { cn } from "@/lib/utils.ts";
import { Citation, openInNewTab } from "./citation.tsx";

type Context = { citations: ReadonlyMap<number, CitedSource> };

/** Only a web address becomes a link: `javascript:`, `data:` and an address without a scheme stay as their text. */
function safeHref(url: string): string | null {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * The text of a node with each citation mark as the numbers it points at, side by side (#259). The marks are read on the
 * tree, so one in code stays code; a mark whose number the reply does not cite stays as written, never hidden.
 */
function withCitations(text: string, context: Context, key: string): ReactNode[] {
  return piecesOf(text).map((piece, index) => {
    if (piece.kind === "text") return piece.text;
    const sources = piece.numbers.map((number) => context.citations.get(number));
    if (sources.some((source) => source === undefined)) return piece.mark;
    return sources.map((source) => source && <Citation key={`${key}-${index}-${source.number}`} cited={source} />);
  });
}

const children = (node: { children: RootContent[] }, context: Context, key: string, tight = false) =>
  node.children.map((child, index) => renderNode(child, context, `${key}.${index}`, tight));

// #314: a reply's heading ranks under the page's and the Room's, and reads at the size of the bubble's text.
const HEADINGS = ["h3", "h4", "h5", "h6", "h6", "h6"] as const;

function renderTable(node: Table, context: Context, key: string) {
  const [head, ...body] = node.children;
  const cells = (row: Table["children"][number], Cell: "th" | "td", rowKey: string) =>
    row.children.map((cell, index) => (
      <Cell
        key={`${rowKey}.${index}`}
        style={{ textAlign: node.align?.[index] ?? undefined }}
        className={cn("border border-border px-2 py-1 text-left align-top", Cell === "th" && "font-medium")}
      >
        {children(cell, context, `${rowKey}.${index}`)}
      </Cell>
    ));
  return (
    // #314: a wide table scrolls inside the bubble, which keeps its width.
    <div key={key} className="max-w-full overflow-x-auto">
      <table className="w-max min-w-full border-collapse text-13 leading-normal">
        {head && (
          <thead className="bg-background">
            <tr>{cells(head, "th", `${key}.h`)}</tr>
          </thead>
        )}
        <tbody>
          {body.map((row, index) => (
            <tr key={`${key}.${index}`}>{cells(row, "td", `${key}.${index}`)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * One node of the reply's tree as React elements. Nothing becomes HTML: raw HTML is shown as the text it is, and an
 * image as its description (#314, out of scope).
 */
function renderNode(node: Nodes, context: Context, key: string, tight = false): ReactNode {
  switch (node.type) {
    case "root":
      return children(node, context, key);
    case "paragraph":
      // In a tight list the item's text is not a paragraph of its own (CommonMark).
      return tight ? children(node, context, key) : <p key={key}>{children(node, context, key)}</p>;
    case "heading": {
      const Heading = HEADINGS[node.depth - 1] ?? "h6";
      return (
        <Heading key={key} className={cn("font-semibold", node.depth === 1 ? "text-base" : "text-sm")}>
          {children(node, context, key)}
        </Heading>
      );
    }
    case "text":
      return withCitations(node.value, context, key);
    case "strong":
      return <strong key={key}>{children(node, context, key)}</strong>;
    case "emphasis":
      return <em key={key}>{children(node, context, key)}</em>;
    case "delete":
      return <del key={key}>{children(node, context, key)}</del>;
    case "inlineCode":
      return (
        <code key={key} className="rounded-sm bg-background px-1 font-mono text-13">
          {node.value}
        </code>
      );
    case "code":
      return (
        <pre key={key} className="overflow-x-auto rounded-md bg-background p-3 font-mono text-13 whitespace-pre">
          <code>{node.value}</code>
        </pre>
      );
    case "break":
      return <br key={key} />;
    case "thematicBreak":
      return <Separator key={key} />;
    case "blockquote":
      return (
        <blockquote key={key} className="flex flex-col gap-2 border-l-2 border-border pl-3">
          {children(node, context, key)}
        </blockquote>
      );
    case "list": {
      const List = node.ordered ? "ol" : "ul";
      return (
        <List
          key={key}
          start={node.ordered && node.start !== 1 ? (node.start ?? undefined) : undefined}
          className={cn("flex flex-col gap-1 pl-5", node.ordered ? "list-decimal" : "list-disc")}
        >
          {node.children.map((item, index) => renderNode(item, context, `${key}.${index}`, !node.spread))}
        </List>
      );
    }
    case "listItem":
      return (
        // #314: a flex item draws no marker, so a loose item spaces its paragraphs with margins and stays a list item.
        <li key={key} className={cn(!tight && "space-y-2")}>
          {node.checked != null && (
            <input type="checkbox" checked={node.checked} disabled aria-label="Done" className="mr-1.5 align-middle" />
          )}
          {children(node, context, key, tight)}
        </li>
      );
    case "table":
      return renderTable(node, context, key);
    case "link": {
      const href = holdsCitation(node) ? null : safeHref(node.url);
      return href === null ? (
        children(node, context, key)
      ) : (
        <a key={key} href={href} {...openInNewTab} className="text-primary underline underline-offset-2">
          {children(node, context, key)}
        </a>
      );
    }
    case "linkReference":
      // Never produced: with no definitions, `[text][label]` is read as text. Its words stay, never a link.
      return children(node, context, key);
    case "image":
    case "imageReference":
      return node.alt ?? "";
    case "html":
      return node.value;
    case "footnoteReference":
      return `[^${node.label ?? node.identifier}]`;
    case "footnoteDefinition":
      return (
        <div key={key} className="flex flex-col gap-2">
          {`[^${node.label ?? node.identifier}]:`}
          {children(node, context, key)}
        </div>
      );
    default:
      // The rest (front matter, math, MDX) is not read with these extensions; show nothing rather than guess.
      return null;
  }
}

/**
 * ADR-0054: reference definitions (`[1]: https://…`) are not read, so they show as the text the model wrote. Read, a
 * definition labelled with a number would turn the `[1]` of `:cite[1]` into a link to its own address, in place of the
 * run's source.
 */
const NO_DEFINITIONS = { disable: { null: ["definition"] } };

type MicromarkExtension = NonNullable<Options["extensions"]>[number];

const COLON = 58;
const SPACE = 32;
const COMMA = 44;
const CLOSE = 93;
const isDigit = (code: number | null) => code !== null && code >= 48 && code <= 57;

/**
 * ADR-0054: a citation mark (`:cite[1]`, `:cite[1, 2]`) is read as one piece of text, so its `[1]` is never the text of
 * a link the model writes after it (`:cite[1](https://…)`): the mark stays the run's source, and what follows it is
 * read as any other text of the reply. Same form as `MARK` in `citations.ts`.
 */
const CITATION_MARKS: MicromarkExtension = {
  text: {
    [COLON]: {
      name: "citationMark",
      tokenize(effects, ok, nok) {
        type State = Parameters<typeof effects.attempt>[1];
        const prefix = ":cite[";
        let at = 0;
        const start: State = (code) => {
          effects.enter("data");
          return opening(code);
        };
        const opening: State = (code) => {
          if (at === prefix.length) return isDigit(code) ? digits(code) : nok(code);
          if (code !== prefix.charCodeAt(at)) return nok(code);
          at += 1;
          effects.consume(code);
          return opening;
        };
        const digits: State = (code) => {
          if (isDigit(code)) {
            effects.consume(code);
            return digits;
          }
          if (code !== CLOSE) return beforeComma(code);
          effects.consume(code);
          effects.exit("data");
          return ok;
        };
        const beforeComma: State = (code) => {
          if (code !== SPACE && code !== COMMA) return nok(code);
          effects.consume(code);
          return code === COMMA ? afterComma : beforeComma;
        };
        const afterComma: State = (code) => {
          if (code === SPACE) {
            effects.consume(code);
            return afterComma;
          }
          return isDigit(code) ? digits(code) : nok(code);
        };
        return start;
      },
    },
  },
};

/** ADR-0054: a link the model writes around a citation mark would wrap the run's source, so it is not a link. */
const holdsCitation = (node: Nodes): boolean =>
  node.type === "text"
    ? piecesOf(node.value).some((piece) => piece.kind === "citations")
    : "children" in node && node.children.some(holdsCitation);

/**
 * #314: the text of an agent's reply read as Markdown (GitHub's flavor, as the models write it) into a tree that is
 * rendered element by element, so no text of the reply ever reaches the page as HTML. The citations (#259) are read on
 * the same tree.
 */
export function MessageMarkdown({ text, citations }: { text: string; citations: CitedSource[] }) {
  const root = useMemo(
    () =>
      fromMarkdown(text, { extensions: [gfm(), NO_DEFINITIONS, CITATION_MARKS], mdastExtensions: [gfmFromMarkdown()] }),
    [text],
  );
  const context = useMemo(
    () => ({ citations: new Map(citations.map((source) => [source.number, source])) }),
    [citations],
  );
  return renderNode(root, context, "0");
}
