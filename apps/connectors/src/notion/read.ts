import type { CoreUpsertRequest } from "../ports/core-client.ts";
import {
  type NotionApi,
  NotionApiError,
  type NotionDatabase,
  type NotionList,
  type NotionPage,
} from "../ports/notion-api.ts";
import { databaseNodeId, notionIdOf, type ParentRef, pageNodeId, parentOf, rootsAmong } from "./parents.ts";
import { type BlockTree, pageSections, pageTitle, plainText } from "./render.ts";

// #251: what the sync reads of Notion. A page gives its document and the pages and databases found among its blocks;
// a database gives its own document, a node of the tree without text, and its rows, each a page under it.

/** A document as the Core takes it, without where it goes (the workspace and the data source are the connector's). */
export type NotionDocument = Omit<CoreUpsertRequest, "workspace_id" | "data_source_id">;

/** A node found under the one read: a page or a database, not read yet. */
export type FoundNode = { nodeId: string; kind: "page" | "database" };

// As in Dust (MAX_BLOCK_NESTING_DEPTH), a page's blocks are read this deep; Notion's own structure can have cycles.
const MAX_BLOCK_DEPTH = 100;
// As in Dust (MAX_SEARCH_PAGE_INDEX), the search is not followed past this many pages of results.
const MAX_SEARCH_PAGES = 500;
// As in Dust (getBlockParent), a block's parents are followed this far up to the page or database that holds it.
const MAX_BLOCK_PARENTS = 8;

/** Every result of a paginated list of Notion, page after page. */
async function all<T>(next: (cursor: string | undefined) => Promise<NotionList<T>>, maxPages = Infinity): Promise<T[]> {
  const results: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const list = await next(cursor);
    results.push(...list.results);
    if (!list.has_more || list.next_cursor === null) break;
    cursor = list.next_cursor;
  }
  return results;
}

/**
 * The blocks of a page, each with the blocks under it. A child page or database is not entered: it is a node of its
 * own, read on its turn.
 */
async function blockTree(api: NotionApi, blockId: string, depth: number, seen: Set<string>): Promise<BlockTree[]> {
  const blocks = await all((cursor) => api.blockChildren(blockId, cursor));
  const trees: BlockTree[] = [];
  for (const block of blocks) {
    if (seen.has(block.id)) continue;
    seen.add(block.id);
    const enters = block.has_children && depth < MAX_BLOCK_DEPTH && !NODE_BLOCKS.has(block.type);
    trees.push({ block, children: enters ? await blockTree(api, block.id, depth + 1, seen) : [] });
  }
  return trees;
}

const NODE_BLOCKS = new Set(["child_page", "child_database"]);

/** The child pages and databases among the blocks, at any depth, in reading order. */
function foundIn(trees: BlockTree[]): FoundNode[] {
  return trees.flatMap(({ block, children }) => {
    if (block.type === "child_page") return [{ nodeId: pageNodeId(block.id), kind: "page" as const }];
    if (block.type === "child_database") return [{ nodeId: databaseNodeId(block.id), kind: "database" as const }];
    return foundIn(children);
  });
}

/** The title a `child_page` or `child_database` block carries. */
function blockTitle(block: BlockTree["block"]): string {
  const content = block[block.type];
  const title = typeof content === "object" && content !== null && "title" in content ? content.title : undefined;
  return typeof title === "string" ? title : "";
}

/**
 * #298: the pages and databases among a page's blocks, at any depth, in reading order, each with the title its block
 * carries: what the choice of what to sync shows under the page, as the integration sees it now.
 */
export async function listPageChildren(
  api: NotionApi,
  nodeId: string,
): Promise<{ nodeId: string; kind: "page" | "database"; title: string }[]> {
  const childrenIn = (trees: BlockTree[]): { nodeId: string; kind: "page" | "database"; title: string }[] =>
    trees.flatMap(({ block, children }) => {
      if (block.type === "child_page")
        return [{ nodeId: pageNodeId(block.id), kind: "page" as const, title: blockTitle(block) || "Untitled" }];
      if (block.type === "child_database") {
        const title = blockTitle(block) || "Untitled Database";
        return [{ nodeId: databaseNodeId(block.id), kind: "database" as const, title }];
      }
      return childrenIn(children);
    });
  return childrenIn(await blockTree(api, notionIdOf(nodeId), 0, new Set()));
}

const updatedAt = (time: string): number => {
  const ms = Date.parse(time);
  return Number.isNaN(ms) ? 0 : ms;
};

/** A page: its document, and the pages and databases among its blocks. A page in the trash is not found. */
export async function readPage(
  api: NotionApi,
  nodeId: string,
  parents: string[],
): Promise<{ document: NotionDocument; found: FoundNode[] }> {
  const page = await api.page(notionIdOf(nodeId));
  if (page.in_trash) throw new NotionApiError("not_found", "The page is in the trash");
  const blocks = await blockTree(api, page.id, 0, new Set());
  return {
    document: {
      document_id: nodeId,
      kind: "page",
      title: pageTitle(page),
      parents,
      sections: pageSections(page, blocks),
      source_url: page.url,
      updated_at_ms: updatedAt(page.last_edited_time),
    },
    found: foundIn(blocks),
  };
}

/**
 * Every row of a table. Notion gives at most 10,000 results per query and marks a query it cut as incomplete; the rows
 * come by creation time, so the next query starts at the time of the last row read, and the rows of that minute read
 * twice count once. A cut window whose rows all share one minute (Notion's grain) cannot go further: `query_incomplete`.
 */
async function tableRows(api: NotionApi, tableId: string): Promise<NotionPage[]> {
  const rows = new Map<string, NotionPage>();
  let from: string | undefined;
  for (;;) {
    let incomplete = false;
    const window = await all(async (cursor) => {
      const page = await api.queryDataSource(tableId, { cursor, createdOnOrAfter: from });
      incomplete ||= page.incomplete;
      return page;
    });
    for (const row of window) rows.set(row.id, row);
    if (!incomplete) return [...rows.values()];
    const last = window.at(-1)?.created_time;
    if (last === undefined || last === from) {
      throw new NotionApiError("query_incomplete", "Notion cut the query of a table where no later window goes on");
    }
    from = last;
  }
}

/**
 * A database: its document, a node of the tree without text, and its rows, read from each of its tables (Notion's data
 * sources). A database in the trash is not found.
 */
export async function readDatabase(
  api: NotionApi,
  nodeId: string,
  parents: string[],
): Promise<{ document: NotionDocument; found: FoundNode[] }> {
  const database = await api.database(notionIdOf(nodeId));
  if (database.in_trash) throw new NotionApiError("not_found", "The database is in the trash");
  const rows = [];
  for (const table of database.data_sources) rows.push(...(await tableRows(api, table.id)));
  return {
    document: {
      document_id: nodeId,
      kind: "database",
      title: plainText(database.title) || "Untitled Database",
      parents,
      sections: [],
      source_url: database.url,
      updated_at_ms: updatedAt(database.last_edited_time),
    },
    found: rows.filter((row) => !row.in_trash).map((row) => ({ nodeId: pageNodeId(row.id), kind: "page" as const })),
  };
}

/** Where an object sits, a block followed up to the page or database that holds it; `unknown` if that fails. */
export async function resolve(api: NotionApi, parent: ParentRef): Promise<Exclude<ParentRef, { kind: "block" }>> {
  let current = parent;
  for (let step = 0; current.kind === "block"; step++) {
    if (step === MAX_BLOCK_PARENTS) return { kind: "unknown" };
    try {
      current = parentOf((await api.block(current.blockId)).parent);
    } catch (error) {
      if (error instanceof NotionApiError && error.code === "not_found") return { kind: "unknown" };
      throw error;
    }
  }
  return current;
}

/**
 * The pages and databases at the top of what the integration sees, by title (Library → Connections, #251). A database
 * shows as one root however many tables it has.
 */
export async function listRoots(
  api: NotionApi,
): Promise<{ nodeId: string; kind: "page" | "database"; title: string }[]> {
  const pages = await all((cursor) => api.search("page", cursor), MAX_SEARCH_PAGES);
  const tables = await all((cursor) => api.search("data_source", cursor), MAX_SEARCH_PAGES);
  const candidates = [];
  for (const page of pages) {
    if (page.object !== "page" || page.in_trash) continue;
    candidates.push({
      nodeId: pageNodeId(page.id),
      kind: "page" as const,
      title: pageTitle(page),
      parent: await resolve(api, parentOf(page.parent)),
    });
  }
  const databases = new Set<string>();
  for (const table of tables) {
    if (table.object !== "data_source" || table.parent.type !== "database_id") continue;
    const nodeId = databaseNodeId(table.parent.database_id);
    if (databases.has(nodeId)) continue;
    databases.add(nodeId);
    candidates.push({
      nodeId,
      kind: "database" as const,
      title: plainText(table.title) || "Untitled Database",
      parent: await resolve(api, parentOf(table.database_parent)),
    });
  }
  return rootsAmong(candidates);
}

/** The page or the database as Notion gives it now; undefined when the integration does not see it, or in the trash. */
async function seen(api: NotionApi, node: FoundNode): Promise<NotionPage | NotionDatabase | undefined> {
  try {
    const id = notionIdOf(node.nodeId);
    const object = node.kind === "page" ? await api.page(id) : await api.database(id);
    return object.in_trash ? undefined : object;
  } catch (error) {
    if (error instanceof NotionApiError && error.code === "not_found") return undefined;
    throw error;
  }
}

/**
 * #318: whether the node is a root now, as `listRoots` would list it: the integration sees it, out of the trash, and it
 * sits at the top of the workspace or under something the integration does not see (`rootsAmong`). A selection checks
 * this for each of its roots, in place of following the whole search again.
 */
export async function isRootNow(api: NotionApi, node: FoundNode): Promise<boolean> {
  const object = await seen(api, node);
  if (object === undefined) return false;
  const parent = await resolve(api, parentOf(object.parent));
  if (parent.kind === "workspace" || parent.kind === "unknown") return true;
  return (await seen(api, parent)) === undefined;
}
