// Derived from the Dust connectors: connectors/src/connectors/notion/lib/notion_api.ts (parsePageBlock,
// parsePropertyValue) and connectors/src/connectors/notion/temporal/activities.ts (renderPageSection), commit 8320e01b96ba8533f2771360004e50733a2682db.
// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to package.json.

import type { CoreUpsertRequest } from "../ports/core-client.ts";
import type { NotionBlock, NotionPage, NotionProperty } from "../ports/notion-api.ts";

// #251: a page of Notion becomes the flat list of sections the Core builds its tree from (ADR-0042). As in Dust, each
// block becomes a line of text by its type, a nested block is indented with "- " under the one that holds it, and a
// heading opens a section at its level (H1, H2, H3); a row of a database starts with its properties. Unlike Dust: the
// pieces of a rich text are joined as written (Dust puts a space between them, which splits a word with two styles),
// the properties are written "Property: value" in the columns' order (Dust writes "$Property: value", last column
// first), and only the headings at the top of the page open sections.

type Section = CoreUpsertRequest["sections"][number];

/** A block with the blocks under it, as the page holds them. */
export type BlockTree = { block: NotionBlock; children: BlockTree[] };

const HEADING_LEVELS: Record<string, number> = { heading_1: 1, heading_2: 2, heading_3: 3 };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** The plain text of a rich text, its pieces joined as written. */
export function plainText(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value
    .map((piece) => (isRecord(piece) && typeof piece.plain_text === "string" ? piece.plain_text : ""))
    .join("");
}

const stringOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

function renderUrl(url: string, caption: string): string {
  return caption === "" ? url : `[${caption}](${url})`;
}

/** A file of Notion (`file` hosted by Notion, `external` elsewhere) as a link, with its caption or its name. */
function fileUrl(file: Record<string, unknown>): string {
  const external = isRecord(file.external) ? stringOf(file.external.url) : null;
  const hosted = isRecord(file.file) ? stringOf(file.file.url) : null;
  return external ?? hosted ?? "NO_URL";
}

/** The line of text of a block, without its children; `null` for a block that says nothing by itself. */
function blockText(block: NotionBlock): string | null {
  const held = block[block.type];
  const content = isRecord(held) ? held : {};
  const rich = () => plainText(content.rich_text);
  switch (block.type) {
    case "paragraph":
    case "numbered_list_item":
    case "callout":
    case "toggle":
    case "template":
      return rich();
    case "heading_1":
    case "heading_2":
    case "heading_3":
      return `${"#".repeat(HEADING_LEVELS[block.type] ?? 1)} ${rich().replace(/\n/g, " ")}`;
    case "bulleted_list_item":
      return `* ${rich()}`;
    case "to_do":
      return `[${content.checked === true ? "x" : " "}] ${rich()}`;
    case "quote":
      return `> ${rich()}`;
    case "code":
      return `\`\`\`${stringOf(content.language) ?? ""} ${rich()} \`\`\``;
    case "equation":
      return stringOf(content.expression);
    case "table_row":
      return `||${(Array.isArray(content.cells) ? content.cells : []).map(plainText).join(" | ")}||`;
    case "bookmark":
    case "embed":
    case "link_preview": {
      const url = stringOf(content.url);
      return url === null ? null : renderUrl(url, plainText(content.caption));
    }
    case "image":
    case "file":
    case "pdf":
    case "video":
    case "audio": {
      const caption = plainText(content.caption);
      const url = fileUrl(content);
      return caption === "" ? url : `[${caption}](${url})`;
    }
    case "child_page":
      return stringOf(content.title);
    case "child_database":
      return `Child Database: ${stringOf(content.title) ?? "Untitled Database"}`;
    default:
      // divider, breadcrumb, table_of_contents, link_to_page, unsupported; and table, column_list, column and
      // synced_block, which hold their text in their children.
      return null;
  }
}

/** The lines of a block and of the blocks under it, each level of nesting indented with "- ". */
function blockLines(tree: BlockTree, indent: string): string[] {
  const text = blockText(tree.block);
  const own = text === null || text.trim() === "" ? [] : [`${indent}${text.trim()}`];
  return [...own, ...tree.children.flatMap((child) => blockLines(child, `- ${indent}`))];
}

/** The text of a property's value; `null` when it is empty or of a type that says nothing as text. */
export function propertyValue(property: NotionProperty): string | null {
  const value = property[property.type];
  switch (property.type) {
    case "title":
    case "rich_text":
      return stringOf(plainText(value));
    case "number":
      return typeof value === "number" ? String(value) : null;
    case "url":
    case "email":
    case "phone_number":
    case "created_time":
    case "last_edited_time":
      return stringOf(value);
    case "select":
    case "status":
      return isRecord(value) ? stringOf(value.name) : null;
    case "multi_select":
      return Array.isArray(value) && value.length > 0
        ? value.map((option) => (isRecord(option) ? (stringOf(option.name) ?? "") : "")).join(", ")
        : null;
    case "date":
      return isRecord(value) ? dateOf(value) : null;
    case "checkbox":
      return value === true ? "Yes" : "No";
    case "people":
      return Array.isArray(value) && value.length > 0
        ? value
            .map((person) => (isRecord(person) ? (stringOf(person.name) ?? stringOf(person.id) ?? "") : ""))
            .join(", ")
        : null;
    case "created_by":
    case "last_edited_by":
      return isRecord(value) ? stringOf(value.name) : null;
    case "files":
      return Array.isArray(value) && value.length > 0
        ? value
            .filter(isRecord)
            .map((file) => `[${stringOf(file.name) ?? ""}](${fileUrl(file)})`)
            .join(", ")
        : null;
    case "formula":
      return isRecord(value) ? formulaOf(value) : null;
    case "relation":
      return Array.isArray(value)
        ? stringOf(
            value
              .filter(isRecord)
              .map((related) => `notion-${String(related.id)}`)
              .join(","),
          )
        : null;
    case "unique_id": {
      if (!isRecord(value) || typeof value.number !== "number") return null;
      const prefix = stringOf(value.prefix);
      return prefix === null ? String(value.number) : `${prefix}-${value.number}`;
    }
    default:
      // button, rollup, verification and the types Notion adds later.
      return null;
  }
}

function dateOf(date: Record<string, unknown>): string | null {
  const start = stringOf(date.start);
  const end = stringOf(date.end);
  return start !== null && end !== null ? `${start} - ${end}` : start;
}

function formulaOf(formula: Record<string, unknown>): string | null {
  const value = formula[String(formula.type)];
  switch (formula.type) {
    case "string":
      return stringOf(value);
    case "number":
      return typeof value === "number" ? String(value) : null;
    case "boolean":
      return typeof value === "boolean" ? String(value) : null;
    case "date":
      return isRecord(value) ? dateOf(value) : null;
    default:
      return null;
  }
}

/** The title of a page: its property of type `title`, or "Untitled". */
export function pageTitle(page: NotionPage): string {
  const property = Object.values(page.properties).find((each) => each.type === "title");
  return (property && propertyValue(property)) ?? "Untitled";
}

/**
 * The sections of a page: for a row of a database, its properties first, one "Property: value" per line, without the
 * title (it is the document's title) nor the empty ones; then the text before the first heading; then one section per
 * heading at the top of the page, at its level, with the heading as prefix.
 */
export function pageSections(page: NotionPage, blocks: BlockTree[]): Section[] {
  const sections: Section[] = [];
  const properties = Object.entries(page.properties)
    .filter(([, property]) => property.type !== "title")
    .flatMap(([name, property]) => {
      const value = propertyValue(property);
      return value === null ? [] : [`${name}: ${value}`];
    });
  if (properties.length > 0) sections.push({ level: 0, content: properties.join("\n") });

  let current: { level: number; prefix?: string; lines: string[] } = { level: 0, lines: [] };
  const close = () => {
    // The text before the first heading is a section only when there is some.
    if (current.prefix === undefined && current.lines.length === 0) return;
    const content = current.lines.join("\n");
    sections.push(
      current.prefix === undefined ? { level: 0, content } : { level: current.level, prefix: current.prefix, content },
    );
  };
  for (const tree of blocks) {
    const level = HEADING_LEVELS[tree.block.type];
    if (level === undefined) {
      current.lines.push(...blockLines(tree, ""));
      continue;
    }
    close();
    // A toggle heading holds its blocks under it: they belong to its section, without indentation.
    current = {
      level,
      prefix: blockText(tree.block) ?? "",
      lines: tree.children.flatMap((child) => blockLines(child, "")),
    };
  }
  close();
  return sections;
}
