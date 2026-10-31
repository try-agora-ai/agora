import type { CollectionResponse, DataSourceListResponse } from "@agora/contracts";

import { formatDate } from "./date-format.ts";

type Item = CollectionResponse["items"][number];
type DataSource = DataSourceListResponse["dataSources"][number];

/** What the Core calls a kind of node, in the words of the screen; a kind it adds later shows as it comes. */
const KINDS: Record<string, { one: string; many: string }> = {
  page: { one: "Page", many: "pages" },
  notion_page: { one: "Page", many: "pages" },
  database: { one: "Database", many: "databases" },
  notion_database: { one: "Database", many: "databases" },
  folder: { one: "Folder", many: "folders" },
  shared_drive: { one: "Shared drive", many: "shared drives" },
  file: { one: "File", many: "files" },
};

export function kindLabel(kind: string): string {
  const known = KINDS[kind];
  if (known) return known.one;
  const words = kind.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "A, B and C". */
export const listOf = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** "5 items", or "2 pages" and "1 folder" when every item is of one kind (pen.dev: Collections / Collection row). */
export function countOf(items: Item[]): string {
  const kinds = new Set(items.map((item) => item.nodeKind));
  const [only] = kinds;
  const known = kinds.size === 1 && typeof only === "string" ? KINDS[only] : undefined;
  if (known && items.length > 0)
    return items.length === 1 ? `1 ${known.one.toLowerCase()}` : `${items.length} ${known.many}`;
  return items.length === 1 ? "1 item" : `${items.length} items`;
}

/**
 * "From Notion and Google Drive · 5 items". The names of the Connections come from the data sources, which only an
 * Owner reads; without them, the count alone.
 */
export function originOf(items: Item[], dataSources: DataSource[] | null): string {
  const from = connectionsOf(items, dataSources);
  return from === null ? countOf(items) : `${from} · ${countOf(items)}`;
}

/** "From Notion and Google Drive", or `null` without the data sources, which only an Owner reads. */
export function connectionsOf(items: Item[], dataSources: DataSource[] | null): string | null {
  const names = (dataSources ?? [])
    .filter((source) => items.some((item) => item.dataSourceId === source.id))
    .map((source) => source.name);
  return names.length === 0 ? null : `From ${listOf(names)}`;
}

/** Under the item's title: the Connection and the kind, or that the whole Connection is in. */
export function itemPath(item: Item, dataSources: DataSource[] | null, ancestors: string[] = []): string {
  if (item.nodeKind === null) return "Everything in this Connection";
  const source = dataSources?.find((known) => known.id === item.dataSourceId)?.name;
  return [...(source === undefined ? [] : [source]), ...ancestors, kindLabel(item.nodeKind)].join(" · ");
}

type ConnectionKind = "notion" | "google_drive" | "files";

const CONNECTION_NAMES: Record<ConnectionKind, string> = {
  notion: "Notion",
  google_drive: "Google Drive",
  files: "Files",
};

/** #285: "Notion, Google Drive and Files", the kinds of Connection the items of a Collection come from. */
export const connectionKindsText = (kinds: ConnectionKind[]) => listOf(kinds.map((kind) => CONNECTION_NAMES[kind]));

/** "5 items", "1 item". */
export const itemCountText = (count: number) => (count === 1 ? "1 item" : `${count} items`);

export const dayOf = (iso: string) => formatDate(new Date(iso));
