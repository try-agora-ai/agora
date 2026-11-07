import type { CollectionResponse, ConnectionRootListResponse, DataSourceListResponse } from "@agora/contracts";
import { type ApiClient, fetchConnectionRoots, fetchConnections } from "./api.ts";
import { type Connection, PROVIDER_NAMES } from "./connections.ts";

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

/**
 * #756 (ADR-0082): Collections by name, those the person reads, and the others as one count after them:
 * ["Sales playbook", "2 Collections you can't read"].
 */
export const namedAndHidden = (names: string[], hidden: number) =>
  hidden === 0 ? names : [...names, `${hidden} ${hidden === 1 ? "Collection" : "Collections"} you can't read`];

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

/** #955: the source of the files sent straight to a Collection, its own folder, apart from the workspace's Files. */
export const COLLECTION_FILES = "Collection files";

/**
 * "From Notion and Google Drive", or `null` without the data sources, which only an Owner reads. #955: the files of
 * the Collection's own folder come from "Collection files", which everyone who sees the Collection is told.
 */
export function connectionsOf(items: Item[], dataSources: DataSource[] | null): string | null {
  const names = (dataSources ?? [])
    .filter((source) => items.some((item) => item.dataSourceId === source.id))
    .map((source) => source.name);
  if (items.some((item) => item.inCollectionFolder === true)) names.push(COLLECTION_FILES);
  return names.length === 0 ? null : `From ${listOf(names)}`;
}

/** Under the item's title: the Connection and the kind, or that the whole Connection is in. */
export function itemPath(item: Item, dataSources: DataSource[] | null, ancestors: string[] = []): string {
  if (item.nodeKind === null) return "Everything in this Connection";
  const source =
    item.inCollectionFolder === true
      ? COLLECTION_FILES
      : dataSources?.find((known) => known.id === item.dataSourceId)?.name;
  return [...(source === undefined ? [] : [source]), ...ancestors, kindLabel(item.nodeKind)].join(" · ");
}

type ConnectionKind = "notion" | "google_drive" | "files" | "collection_folder";

const CONNECTION_NAMES: Record<ConnectionKind, string> = {
  notion: "Notion",
  google_drive: "Google Drive",
  files: "Files",
  collection_folder: COLLECTION_FILES,
};

/** #285: "Notion, Google Drive and Files", the kinds of Connection the items of a Collection come from. */
export const connectionKindsText = (kinds: ConnectionKind[]) => listOf(kinds.map((kind) => CONNECTION_NAMES[kind]));

/** "5 items", "1 item". */
export const itemCountText = (count: number) => (count === 1 ? "1 item" : `${count} items`);

export const dayOf = (iso: string) => formatDate(new Date(iso));

type Root = ConnectionRootListResponse["roots"][number];

/** The longest name a Collection takes (`CreateCollectionBody`). */
const NAME_MAX = 80;

/**
 * #739: New collection from a Connection: the roots it syncs, picked under its data source, and a name from them
 * ("Notion · Sales"). The API gives the Connection without its data source, which the Core names and kinds as the
 * Connection (`ensureDataSource`): one that matches no data source, or more than one, picks nothing, rather than a
 * guess.
 */
export function collectionFromConnection(
  connection: Pick<Connection, "kind" | "name">,
  roots: Root[],
  dataSources: DataSource[],
): { name: string; items: Item[] } {
  const synced = roots.filter((root) => root.selected);
  const titles = synced.map((root) => root.title);
  const what = titles.length <= 2 ? listOf(titles) : `${titles[0]} and ${titles.length - 1} more`;
  const provider = PROVIDER_NAMES[connection.kind];
  const name = (what === "" ? provider : `${provider} · ${what}`).slice(0, NAME_MAX).trimEnd();
  const [source, another] = dataSources.filter(
    (source) => source.kind === connection.kind && source.name === connection.name,
  );
  if (source === undefined || another !== undefined) return { name, items: [] };
  return {
    name,
    items: synced.map((root) => ({ dataSourceId: source.id, nodeId: root.id, title: root.title, nodeKind: root.kind })),
  };
}

/**
 * #739: the Connection a new Collection starts from and the roots its account sees, or `null` when either cannot be
 * read and New collection opens empty; `"signed-out"` when the session ended.
 */
export async function readConnectionChoice(
  client: ApiClient,
  connectionId: string,
  signal: AbortSignal,
): Promise<{ connection: Connection; roots: Root[] } | null | "signed-out"> {
  const [listed, rooted] = await Promise.all([
    fetchConnections(client, signal),
    fetchConnectionRoots(client, connectionId, signal),
  ]);
  if (!listed.ok && listed.failure === "unauthenticated") return "signed-out";
  if (!rooted.ok && rooted.failure === "unauthenticated") return "signed-out";
  const connection = listed.ok ? listed.value.connections.find((one) => one.id === connectionId) : undefined;
  if (connection === undefined || !rooted.ok) return null;
  return { connection, roots: rooted.value.roots };
}
