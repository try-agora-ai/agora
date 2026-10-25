import type { Image, ImageReference, Link, Nodes, Root, RootContent, Table } from "mdast";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Separator } from "@/components/ui/separator";
import { type CitedSource, piecesOf, type TextPiece } from "@/lib/citations.ts";
import { cn } from "@/lib/utils.ts";
import { Citation, openInNewTab } from "./citation.tsx";

/** A mark as the model wrote it (`written`, with its escape, for code) and as the screen reads it (`piece`). */
type Mark = { written: string; piece: Extract<TextPiece, { kind: "citations" }> };

type Context = { citations: ReadonlyMap<number, CitedSource>; marks: readonly Mark[] };

/**
 * ADR-0067: before the parser, each citation mark becomes a token the Markdown reads as plain text and the model cannot
 * write: the mark's index between two private-use characters, after the colon the mark starts with, so the text around
 * it reads as it did with the mark. Whatever the model writes, the parser never sees a mark's `[n]`.
 */
const OPEN = "\uE000";
const CLOSE = "\uE001";
const TOKEN = /:\uE000(\d+)\uE001/g;
// The model's own private-use characters leave first, also written as references, which the parser would decode.
const PRIVATE = /[\uE000\uE001]|&#(?:[xX]0*[eE]00[01]|0*5734[45]);/g;

function tokenized(text: string): { markdown: string; marks: Mark[] } {
  let clean = text;
  for (let before = ""; before !== clean; ) {
    before = clean;
    clean = clean.replace(PRIVATE, "");
  }
  const marks: Mark[] = [];
  let markdown = "";
  for (const piece of piecesOf(clean)) {
    if (piece.kind === "text") {
      markdown += piece.text;
      continue;
    }
    // ADR-0067: an escaped mark (`\:cite[1]`) is still the citation the post read (ADR-0048), and the escape goes with
    // it; after an escaped backslash (`\\:cite[1]`) the mark is not escaped.
    const escaped = (/\\+$/.exec(markdown)?.[0].length ?? 0) % 2 === 1;
    if (escaped) markdown = markdown.slice(0, -1);
    markdown += `:${OPEN}${marks.length}${CLOSE}`;
    marks.push({ written: escaped ? `\\${piece.mark}` : piece.mark, piece });
  }
  return { markdown, marks };
}

/** Text that is not read for citations (code, raw HTML) shows each mark as the model wrote it. */
const asWritten = (value: string, context: Context) =>
  value.replace(TOKEN, (_token, index: string) => context.marks[Number(index)]?.written ?? "");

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
 * The text of a node with each mark's token as the citations it points at, side by side (#259). Code keeps its marks
 * as code; a mark whose number the reply does not cite shows as written, never hidden and never a link.
 */
function withCitations(text: string, context: Context, key: string): ReactNode[] {
  return text.split(TOKEN).map((part, index) => {
    if (index % 2 === 0) return part;
    const mark = context.marks[Number(part)];
    if (mark === undefined) return "";
    const sources = mark.piece.numbers.map((number) => context.citations.get(number));
    if (sources.some((source) => source === undefined)) return mark.piece.mark;
    return sources.map((source) => source && <Citation key={`${key}-${index}-${source.number}`} cited={source} />);
  });
}

/** Every string a node and the nodes inside it carry: text, code, and each address, title and description. */
const stringsOf = (node: Nodes): string[] => [
  ...[
    "value" in node ? node.value : null,
    "url" in node ? node.url : null,
    "title" in node ? node.title : null,
    "alt" in node ? node.alt : null,
  ].filter((each) => typeof each === "string"),
  ...("children" in node ? node.children.flatMap(stringsOf) : []),
];

const tokensOf = (strings: string[]) => strings.flatMap((each) => each.match(TOKEN) ?? []);

/**
 * ADR-0067: the marks in a link's or an image's address and title that its text does not show. They show after the
 * text as any citation, so dropping the address never drops a citation.
 */
function marksBeyond(node: Link | Image | ImageReference, shown: string[], context: Context, key: string) {
  const inText = new Set(tokensOf(shown));
  const beyond = tokensOf(["url" in node ? node.url : "", "title" in node ? (node.title ?? "") : ""]).filter(
    (token) => !inText.has(token),
  );
  return withCitations(beyond.join(""), context, `${key}.b`);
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
          {asWritten(node.value, context)}
        </code>
      );
    case "code":
      return (
        <pre key={key} className="overflow-x-auto rounded-md bg-background p-3 font-mono text-13 whitespace-pre">
          <code>{asWritten(node.value, context)}</code>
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
      // ADR-0067: a link with a mark anywhere in it (its text, address or title, or an image's in it) is not a link,
      // so the run's source is never inside the model's link nor its address made of a mark.
      const holdsMark = stringsOf(node).some((each) => each.search(TOKEN) !== -1);
      const href = holdsMark ? null : safeHref(node.url);
      return href === null ? (
        [...children(node, context, key), ...marksBeyond(node, node.children.flatMap(stringsOf), context, key)]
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
    case "imageReference": {
      const alt = node.alt ?? "";
      return [...withCitations(alt, context, key), ...marksBeyond(node, [alt], context, key)];
    }
    case "html":
      return asWritten(node.value, context);
    case "footnoteReference":
      return withCitations(`[^${node.label ?? node.identifier}]`, context, key);
    case "footnoteDefinition":
      return (
        <div key={key} className="flex flex-col gap-2">
          {withCitations(`[^${node.label ?? node.identifier}]:`, context, `${key}.l`)}
          {children(node, context, key)}
        </div>
      );
    default:
      // The rest (front matter, math, MDX) is not read with these extensions; show nothing rather than guess.
      return null;
  }
}

type Parse = (markdown: string) => Root;

let parse: Parse | null = null;
let loading: Promise<Parse | null> | null = null;

/**
 * #457: the parser is a chunk of its own, downloaded once. Work starts it as it opens, so a Room's replies seldom wait
 * for it; a download that fails is tried again by the next reply that renders, which shows its text meanwhile.
 */
export function loadMarkdown(): Promise<Parse | null> {
  loading ??= import("@/lib/parse-markdown.ts").then(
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

/**
 * #314: the text of an agent's reply read as Markdown (GitHub's flavor, as the models write it) into a tree that is
 * rendered element by element, so no text of the reply ever reaches the page as HTML. The citations (#259) are read on
 * the same tree, from the tokens their marks became. Until the parser arrives (#457), the text shows as written.
 */
export function MessageMarkdown({ text, citations }: { text: string; citations: CitedSource[] }) {
  const [parser, setParser] = useState(() => parse);
  useEffect(() => {
    if (parser) return;
    let current = true;
    void loadMarkdown().then((loaded) => {
      if (current && loaded) setParser(() => loaded);
    });
    return () => {
      current = false;
    };
  }, [parser]);
  const parsed = useMemo(() => {
    if (!parser) return null;
    const { markdown, marks } = tokenized(text);
    return { root: parser(markdown), marks };
  }, [text, parser]);
  const marks = parsed?.marks;
  const context = useMemo(
    () => ({ citations: new Map(citations.map((source) => [source.number, source])), marks: marks ?? [] }),
    [citations, marks],
  );
  return parsed ? renderNode(parsed.root, context, "0") : text;
}
