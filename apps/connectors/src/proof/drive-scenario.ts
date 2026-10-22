import type { Deps } from "../deps.ts";
import { type DriveDocument, driveNodeId, listDriveRoots, readFile, readFolder } from "../drive/read.ts";
import { type DriveApi, DriveApiError, type DriveChange } from "../ports/drive-api.ts";
import { type Checklist, eventually, pausesOn } from "./checklist.ts";
import type { Poll } from "./run.ts";
import type { DriveSetup, DriveWriter } from "./writers.ts";

// #260: the four operations on Google Drive, read with the Connectors' own code (`drive/read.ts`) through the adapter:
// the initial load of a folder with a file of each type, an edit, a creation and a deletion, to the trash and for good.
// What the incremental cycle reads (#254), Drive's changes since a page token, is looked at after each of the three.

// The most nodes a load reads under the root: the test content is a handful; leftovers of an earlier run are tolerated.
const MAX_NODES = 300;
// The workspace the documents would go to: the extraction the proof uses is the fake Core's, which keeps nothing.
const WORKSPACE = "proof";

type FolderNode = { nodeId: string; kind: "folder"; parents: string[] };

/** The document's text as one string, its title included: where a marker is looked for. */
const textOf = (document: DriveDocument) => `${document.title}\n${JSON.stringify(document.sections)}`;

/** What the load made of each node under the root: a document, a folder, the reason to skip it, or why it failed. */
async function readTree(
  deps: Pick<Deps, "core" | "logger">,
  api: DriveApi,
  rootFolderId: string,
): Promise<Map<string, string>> {
  const outcomes = new Map<string, string>();
  const folders: FolderNode[] = [{ nodeId: driveNodeId(rootFolderId), kind: "folder", parents: [] }];
  const files: { nodeId: string; parents: string[] }[] = [];
  for (let folder = folders.shift(); folder !== undefined && outcomes.size < MAX_NODES; folder = folders.shift()) {
    const parents = [folder.nodeId, ...folder.parents];
    const { found } = await readFolder(api, { ...folder, parents });
    outcomes.set(folder.nodeId, "folder");
    for (const node of found) {
      if (node.skipReason !== undefined) outcomes.set(node.nodeId, node.skipReason);
      else if (node.kind === "folder") folders.push({ nodeId: node.nodeId, kind: "folder", parents });
      else files.push({ nodeId: node.nodeId, parents });
    }
  }
  for (const file of files.slice(0, MAX_NODES)) {
    const read = await readFile(deps, api, { workspaceId: WORKSPACE, nodeId: file.nodeId, parents: file.parents });
    outcomes.set(file.nodeId, outcomeOf(read));
  }
  return outcomes;
}

function outcomeOf(read: Awaited<ReturnType<typeof readFile>>): string {
  if (read.ok) return "document";
  return "skip" in read ? read.skip : `failed: ${read.failure}`;
}

/** Drive's changes from a page token on, as the cycle reads them, gathered across looks. */
class ChangeFeed {
  readonly seen: DriveChange[] = [];
  readonly #api: DriveApi;
  #token: string;

  constructor(api: DriveApi, token: string) {
    this.#api = api;
    this.#token = token;
  }

  /** Reads the changes since the last look, to the last page, and moves on to the token Drive gives for the next. */
  async read(): Promise<DriveChange[]> {
    for (;;) {
      const page = await this.#api.changes(this.#token, undefined);
      this.seen.push(...page.changes);
      if (page.nextPageToken !== undefined) this.#token = page.nextPageToken;
      else {
        this.#token = page.newStartPageToken;
        return this.seen;
      }
    }
  }
}

const notRead = async (look: () => Promise<unknown>): Promise<true | string> => {
  try {
    await look();
    return "it is still read";
  } catch (error) {
    if (error instanceof DriveApiError && error.code === "not_found") return true;
    throw error;
  }
};

export async function driveScenario(
  api: DriveApi,
  writer: DriveWriter,
  deps: Pick<Deps, "core" | "logger">,
  checks: Checklist,
  options: { runId: string; poll: Poll; refused: DriveApi },
): Promise<void> {
  await checks.check("load", "a refused token pauses the sync for reconnecting", () =>
    pausesOn(() => listDriveRoots(options.refused)),
  );
  let setup: DriveSetup | undefined;
  const prepared = await checks.check("load", "the writer prepares the test content", async () => {
    setup = await writer.setUp(options.runId);
    return true;
  });
  if (!prepared || setup === undefined) return;
  const marker = (what: string) => `agora-proof-${options.runId}-${what}`;
  await operations(api, writer, deps, checks, { setup, marker, poll: options.poll });
}

async function operations(
  api: DriveApi,
  writer: DriveWriter,
  deps: Pick<Deps, "core" | "logger">,
  checks: Checklist,
  options: { setup: DriveSetup; marker: (what: string) => string; poll: Poll },
): Promise<void> {
  const { setup, marker } = options;
  const root = driveNodeId(setup.rootFolderId);
  const file = (id: string) =>
    readFile(deps, api, { workspaceId: WORKSPACE, nodeId: driveNodeId(id), parents: [driveNodeId(id), root] });
  const holds = async (id: string, text: string): Promise<true | string> => {
    const read = await file(id);
    if (!read.ok || !("document" in read)) return `read as ${read.ok ? "unchanged" : outcomeOf(read)}`;
    return textOf(read.document).includes(text) ? true : "the text read does not hold what was written";
  };
  let feed: ChangeFeed | undefined;
  const inChanges = (id: string, what: (change: DriveChange) => boolean) => () =>
    eventually(options.poll, async () => {
      if (feed === undefined) return "the changes were not followed";
      const changes = await feed.read();
      return changes.some((change) => change.fileId === id && what(change)) ? true : "not among the changes";
    });

  // The initial load, and the changes from its end on.
  await checks.check("load", "the root is among the roots", async () =>
    (await listDriveRoots(api)).some((each) => each.nodeId === root) ? true : "not listed",
  );
  await checks.check("load", "every file prepared is read as its type says", async () => {
    const outcomes = await readTree(deps, api, setup.rootFolderId);
    const wrong = setup.expected.flatMap(({ nodeId, outcome }) => {
      const got = outcomes.get(nodeId) ?? "not found";
      return got === outcome ? [] : [`${outcome} read as ${got}`];
    });
    return wrong.length === 0 ? true : `${wrong.length} of ${setup.expected.length}: ${wrong.sort().join("; ")}`;
  });
  const following = await checks.check("load", "the changes are followed from the end of the load", async () => {
    feed = new ChangeFeed(api, await api.startPageToken(undefined));
    return true;
  });
  if (!following) return;

  // An edit.
  const edited = await checks.check("edit", "the writer edits a file", async () => {
    await writer.writeText(setup.editFileId, marker("edited"));
    return true;
  });
  if (!edited) return;
  await checks.check("edit", "the edited file is read with its new text", () =>
    holds(setup.editFileId, marker("edited")),
  );
  await checks.check(
    "edit",
    "the changes tell the edited file",
    inChanges(setup.editFileId, (change) => !change.removed),
  );

  // A creation.
  let created = "";
  const wrote = await checks.check("create", "the writer creates a Doc", async () => {
    created = await writer.createDoc(setup.rootFolderId, marker("created"));
    return true;
  });
  if (!wrote) return;
  await checks.check("create", "the new file is found in its folder", async () => {
    const { found } = await readFolder(api, { nodeId: root, kind: "folder", parents: [root] });
    return found.some((node) => node.nodeId === driveNodeId(created)) ? true : "not among the folder's files";
  });
  await checks.check("create", "the new file is read with its text", () => holds(created, marker("created")));
  await checks.check(
    "create",
    "the changes tell the new file",
    inChanges(created, (change) => !change.removed),
  );

  // A deletion, to the trash and for good.
  const deleted = await checks.check("delete", "the writer trashes the new file and deletes another", async () => {
    await writer.trash(created);
    await writer.remove(setup.removeFileId);
    return true;
  });
  if (!deleted) return;
  await checks.check("delete", "the trashed file is not read", () => notRead(() => file(created)));
  await checks.check("delete", "the deleted file is not read", () => notRead(() => file(setup.removeFileId)));
  await checks.check(
    "delete",
    "the changes tell the trashed file in the trash",
    inChanges(created, (change) => change.file?.trashed === true),
  );
  await checks.check(
    "delete",
    "the changes tell the deleted file removed",
    inChanges(setup.removeFileId, (change) => change.removed),
  );
}
