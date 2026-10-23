import type { Nodes, Root, RootContent, Table } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { type ReactNode, useMemo } from "react";
import { Separator } from "@/components/ui/separator";
import { type CitedSource, piecesOf } from "@/lib/citations.ts";
import { cn } from "@/lib/utils.ts";
import { Citation, openInNewTab } from "./citation.tsx";

type Context = {
  citations: ReadonlyMap<number, CitedSource>;
  /** The link definitions of the reply (`[brief]: https://…`), for the links that point at them by label. */
  definitions: ReadonlyMap<string, string>;
};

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
        <li key={key} className={cn(!tight && "flex flex-col gap-2")}>
          {node.checked != null && (
            <input type="checkbox" checked={node.checked} disabled aria-label="Done" className="mr-1.5 align-middle" />
          )}
          {children(node, context, key, tight)}
        </li>
      );
    case "table":
      return renderTable(node, context, key);
    case "link": {
      const href = safeHref(node.url);
      return href === null ? (
        children(node, context, key)
      ) : (
        <a key={key} href={href} {...openInNewTab} className="text-primary underline underline-offset-2">
          {children(node, context, key)}
        </a>
      );
    }
    case "linkReference": {
      const url = context.definitions.get(node.identifier);
      const href = url === undefined ? null : safeHref(url);
      return href === null ? (
        children(node, context, key)
      ) : (
        <a key={key} href={href} {...openInNewTab} className="text-primary underline underline-offset-2">
          {children(node, context, key)}
        </a>
      );
    }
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
    case "definition":
      return null;
    default:
      // The rest (front matter, math, MDX) is not read with these extensions; show nothing rather than guess.
      return null;
  }
}

function definitionsOf(root: Root): Map<string, string> {
  const found = new Map<string, string>();
  const visit = (node: Nodes) => {
    if (node.type === "definition" && !found.has(node.identifier)) found.set(node.identifier, node.url);
    if ("children" in node) for (const child of node.children) visit(child);
  };
  visit(root);
  return found;
}

/**
 * #314: the text of an agent's reply read as Markdown (GitHub's flavor, as the models write it) into a tree that is
 * rendered element by element, so no text of the reply ever reaches the page as HTML. The citations (#259) are read on
 * the same tree.
 */
export function MessageMarkdown({ text, citations }: { text: string; citations: CitedSource[] }) {
  const root = useMemo(() => fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }), [text]);
  const context = useMemo(
    () => ({
      citations: new Map(citations.map((source) => [source.number, source])),
      definitions: definitionsOf(root),
    }),
    [citations, root],
  );
  return renderNode(root, context, "0");
}
