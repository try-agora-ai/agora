// #260: who writes the test content of a run, on each side of the proof. On the real side, with a credential of its own
// that may write (docs/real-sources-proof.md), apart from the Ágora's, which only reads; on the recorded side, the fakes
// changed in memory. Every text a writer writes is a marker of the run, never anyone's content.

/** The test content of Notion a run reads, by id. */
export type NotionSetup = {
  /** The page selected as the root, shared with the Ágora's integration. */
  rootPageId: string;
  /** Where the run creates a page. */
  parentPageId: string;
  /** A page whose text the run edits. */
  editPageId: string;
  /** A database under the root, its table, and a row of it the run edits. */
  databaseId: string;
  dataSourceId: string;
  rowId: string;
  /** The nodes the initial load must read (`notion-<id>`, `notion-database-<id>`). */
  expected: string[];
};

export interface NotionWriter {
  setUp(runId: string): Promise<NotionSetup>;
  /** The page's text becomes, or now holds, `marker`: an edit, which Notion tells by the page's edit time. */
  writeText(pageId: string, marker: string): Promise<void>;
  /** A page under `parentPageId`, titled and written with `marker`; its id. */
  createPage(parentPageId: string, marker: string): Promise<string>;
  /** A row of the table, titled `marker`; its id. */
  createRow(dataSourceId: string, marker: string): Promise<string>;
  /** The page or the row goes to the trash: Notion's API deletes nothing for good. */
  trash(pageId: string): Promise<void>;
  /** Takes away what the run wrote; called whatever happened, so it must not fail on what is already gone. */
  tearDown(): Promise<void>;
}

/** What the initial load of Drive must make of a node: a document, a folder, or a file skipped for its type. */
type DriveOutcome = "document" | "folder" | "unsupported_type";

/** The test content of Drive a run reads, by id. */
export type DriveSetup = {
  /** The folder selected as the root, at the top of the account's My Drive. */
  rootFolderId: string;
  /** A file whose text the run edits. */
  editFileId: string;
  /** A file the run deletes for good. */
  removeFileId: string;
  expected: { nodeId: string; outcome: DriveOutcome }[];
};

export interface DriveWriter {
  setUp(runId: string): Promise<DriveSetup>;
  /** The file's text becomes `marker`. */
  writeText(fileId: string, marker: string): Promise<void>;
  /** A Google Doc in the folder, named and written with `marker`; its id. */
  createDoc(folderId: string, marker: string): Promise<string>;
  /** The file goes to the trash. */
  trash(fileId: string): Promise<void>;
  /** The file is deleted for good. */
  remove(fileId: string): Promise<void>;
  /** Takes away what the run wrote; called whatever happened, so it must not fail on what is already gone. */
  tearDown(): Promise<void>;
}
