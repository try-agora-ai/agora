import { databaseNodeId, pageNodeId } from "../notion/parents.ts";
import { type FoundNode, listRoots, type NotionDocument, readDatabase, readPage } from "../notion/read.ts";
import { type NotionApi, NotionApiError } from "../ports/notion-api.ts";
import { type Checklist, eventually, pausesOn } from "./checklist.ts";
import type { Poll } from "./run.ts";
import type { NotionSetup, NotionWriter } from "./writers.ts";

// #260: the four operations on Notion, read with the Connectors' own code (`notion/read.ts`) through the adapter: the
// initial load of a root, an edit, a creation and a deletion, each of a page and of a row of a database. What the
// incremental cycle reads (#252), the pages most recently edited, is looked at after the edit and the creation.

// The most nodes a load reads under the root: the test content is a handful; leftovers of an earlier run are tolerated.
const MAX_NODES = 300;
// The pages of the search for edited pages the proof reads: the most recently edited come first.
const MAX_SEARCH_PAGES = 3;

/** The document's text as one string, its title included: where a marker is looked for. */
const textOf = (document: NotionDocument) => `${document.title}\n${JSON.stringify(document.sections)}`;

const read = (api: NotionApi, node: FoundNode) =>
  node.kind === "page" ? readPage(api, node.nodeId, [node.nodeId]) : readDatabase(api, node.nodeId, [node.nodeId]);

/** Every document under the root, read as the sync reads them; a node Notion does not give is left out. */
async function readTree(api: NotionApi, rootPageId: string): Promise<Map<string, NotionDocument>> {
  const documents = new Map<string, NotionDocument>();
  const queue: FoundNode[] = [{ nodeId: pageNodeId(rootPageId), kind: "page" }];
  const seen = new Set(queue.map((node) => node.nodeId));
  for (let node = queue.shift(); node !== undefined && documents.size < MAX_NODES; node = queue.shift()) {
    try {
      const { document, found } = await read(api, node);
      documents.set(node.nodeId, document);
      for (const child of found) {
        if (!seen.has(child.nodeId)) queue.push(child);
        seen.add(child.nodeId);
      }
    } catch (error) {
      if (!(error instanceof NotionApiError && error.code === "not_found")) throw error;
    }
  }
  return documents;
}

/** The nodes of the pages most recently edited, as the cycle asks Notion for them. */
async function editedPages(api: NotionApi): Promise<Set<string>> {
  const nodes = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_SEARCH_PAGES; page++) {
    const list = await api.searchEditedPages(cursor);
    for (const each of list.results) nodes.add(pageNodeId(each.id));
    if (!list.has_more || list.next_cursor === null) break;
    cursor = list.next_cursor;
  }
  return nodes;
}

const holds = (document: NotionDocument, marker: string): true | string =>
  textOf(document).includes(marker) ? true : "the text read does not hold what was written";

/** The look at whether Notion takes the Ágora's token: what a refusal means is told once, instead of by every read. */
const takesToken = async (api: NotionApi): Promise<true | string> => {
  try {
    await api.search("page", undefined);
    return true;
  } catch (error) {
    if (!(error instanceof NotionApiError && error.code === "unauthorized")) throw error;
    return "refused: a connector with this token waits in needs_reconnecting until an Owner reconnects it (#255); a new token: docs/real-sources-proof.md";
  }
};

const notRead = async (look: () => Promise<unknown>): Promise<true | string> => {
  try {
    await look();
    return "it is still read";
  } catch (error) {
    if (error instanceof NotionApiError && error.code === "not_found") return true;
    throw error;
  }
};

export async function notionScenario(
  api: NotionApi,
  writer: NotionWriter,
  checks: Checklist,
  options: { runId: string; poll: Poll; refused: NotionApi },
): Promise<void> {
  const marker = (what: string) => `agora-proof-${options.runId}-${what}`;
  await checks.check("load", "a refused token pauses the sync for reconnecting", () =>
    pausesOn(() => listRoots(options.refused)),
  );
  // Without the Ágora's token nothing is read: the writer writes no test content.
  if (!(await checks.check("load", "Notion takes the Ágora's token", () => takesToken(api)))) return;
  let setup: NotionSetup | undefined;
  const prepared = await checks.check("load", "the writer prepares the test content", async () => {
    setup = await writer.setUp(options.runId);
    return true;
  });
  if (!prepared || setup === undefined) return;
  await operations(api, writer, checks, { ...options, setup, marker });
}

async function operations(
  api: NotionApi,
  writer: NotionWriter,
  checks: Checklist,
  options: { setup: NotionSetup; marker: (what: string) => string; poll: Poll },
): Promise<void> {
  const { setup, marker } = options;
  const page = (id: string) => ({ nodeId: pageNodeId(id), kind: "page" as const });
  const database = { nodeId: databaseNodeId(setup.databaseId), kind: "database" as const };
  const inSearch = (id: string) => () =>
    eventually(options.poll, async () =>
      (await editedPages(api)).has(pageNodeId(id)) ? true : "not among the pages most recently edited",
    );

  // The initial load.
  await checks.check("load", "the root is among the roots", async () =>
    (await listRoots(api)).some((root) => root.nodeId === pageNodeId(setup.rootPageId)) ? true : "not listed",
  );
  await checks.check("load", "every page, database and row prepared is read", async () => {
    const documents = await readTree(api, setup.rootPageId);
    const missing = setup.expected.filter((nodeId) => !documents.has(nodeId)).length;
    return missing === 0 ? true : `${missing} of ${setup.expected.length} were not read`;
  });

  // An edit of a page and of a row.
  const edited = await checks.check("edit", "the writer edits a page and a row", async () => {
    await writer.writeText(setup.editPageId, marker("edited-page"));
    await writer.writeText(setup.rowId, marker("edited-row"));
    return true;
  });
  if (!edited) return;
  await checks.check("edit", "the edited page is read with its new text", async () =>
    holds((await read(api, page(setup.editPageId))).document, marker("edited-page")),
  );
  await checks.check("edit", "the edited row is read with its new text", async () =>
    holds((await read(api, page(setup.rowId))).document, marker("edited-row")),
  );
  await checks.check("edit", "the cycle finds the edited page", inSearch(setup.editPageId));

  // A creation of a page and of a row.
  let created = "";
  let row = "";
  const wrote = await checks.check("create", "the writer creates a page and a row", async () => {
    created = await writer.createPage(setup.parentPageId, marker("created-page"));
    row = await writer.createRow(setup.dataSourceId, marker("created-row"));
    return true;
  });
  if (!wrote) return;
  await checks.check("create", "the new page is found under its parent", async () =>
    (await read(api, page(setup.parentPageId))).found.some((node) => node.nodeId === pageNodeId(created))
      ? true
      : "not among the parent's pages",
  );
  await checks.check("create", "the new page is read with its text", async () =>
    holds((await read(api, page(created))).document, marker("created-page")),
  );
  await checks.check("create", "the new row is found in its database", async () =>
    (await read(api, database)).found.some((node) => node.nodeId === pageNodeId(row)) ? true : "not among the rows",
  );
  await checks.check("create", "the new row is read with its title", async () =>
    holds((await read(api, page(row))).document, marker("created-row")),
  );
  await checks.check("create", "the cycle finds the new page", inSearch(created));

  // A deletion: Notion's API deletes nothing for good, it puts the page in the trash.
  const trashed = await checks.check("delete", "the writer trashes the new page and row", async () => {
    await writer.trash(created);
    await writer.trash(row);
    return true;
  });
  if (!trashed) return;
  await checks.check("delete", "the trashed page is not read", () => notRead(() => read(api, page(created))));
  await checks.check("delete", "the trashed row is not read", () => notRead(() => read(api, page(row))));
  await checks.check("delete", "the trashed row leaves its database", async () =>
    (await read(api, database)).found.some((node) => node.nodeId === pageNodeId(row)) ? "still among the rows" : true,
  );
}
