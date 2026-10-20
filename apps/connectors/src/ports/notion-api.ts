// Notion's public API (#251), as the Connectors read it: the part of its objects the connector uses, in Notion's own
// JSON shape (snake_case), at the version fixed in the configuration (`CONNECTORS_NOTION_VERSION`). The adapter speaks
// HTTP; nothing here is a type of an SDK. Every method rejects with `NotionApiError` when Notion did not give the
// object; the token never appears in an error.

/** A piece of rich text: only its plain text is read. */
type NotionRichText = { plain_text: string };

/** Where a page, a database or a block sits. `data_source_id` comes with the database it belongs to. */
export type NotionParent =
  | { type: "workspace" }
  | { type: "page_id"; page_id: string }
  | { type: "database_id"; database_id: string }
  | { type: "data_source_id"; data_source_id: string; database_id: string }
  | { type: "block_id"; block_id: string }
  | { type: "other" };

/** A property value of a page, by its type (`title`, `select`, `date`, …): read by `type` and the field of that name. */
export type NotionProperty = { type: string } & Record<string, unknown>;

export type NotionPage = {
  object: "page";
  id: string;
  parent: NotionParent;
  /** In the order Notion gives them, which is the order of the database's columns. */
  properties: Record<string, NotionProperty>;
  url: string | null;
  /** To the minute, as all of Notion's times. */
  created_time: string;
  last_edited_time: string;
  in_trash: boolean;
};

/** One table of a database (Notion's API since 2025-09-03): the rows are its pages. */
export type NotionDataSource = {
  object: "data_source";
  id: string;
  title: NotionRichText[];
  /** The database the table belongs to. */
  parent: NotionParent;
  /** Where that database sits. */
  database_parent: NotionParent;
};

export type NotionDatabase = {
  object: "database";
  id: string;
  title: NotionRichText[];
  parent: NotionParent;
  data_sources: { id: string; name: string }[];
  url: string | null;
  last_edited_time: string;
  in_trash: boolean;
};

/** A block of a page: `type` names the field that holds its content (`paragraph`, `heading_1`, …). */
export type NotionBlock = {
  object: "block";
  id: string;
  type: string;
  has_children: boolean;
  parent: NotionParent;
} & Record<string, unknown>;

/** A page of a paginated list: `next_cursor` is the cursor of the next one while `has_more`. */
export type NotionList<T> = { results: T[]; next_cursor: string | null; has_more: boolean };

/**
 * A page of a query of a table. `incomplete` when Notion cut the query at its limit of results: then `has_more` is
 * false though rows are left, and only another query (a later window of creation time) reads them.
 */
type NotionQueryPage = NotionList<NotionPage> & { incomplete: boolean };

/**
 * Why Notion did not give the object: the token refused (`unauthorized`); the object missing, in the trash, not
 * shared with the integration or not readable by the API, such as a linked database (`not_found`); still rate limited
 * after the waits Notion asked for (`rate_limited`, with the wait it asks for now); Notion down (`unavailable`); or a
 * table's rows Notion cut at its limit of results with no way to go on (`query_incomplete`). `rate_limited` and
 * `unavailable` are worth another attempt later.
 */
export type NotionErrorCode = "unauthorized" | "not_found" | "rate_limited" | "unavailable" | "query_incomplete";

export class NotionApiError extends Error {
  override name = "NotionApiError";
  readonly code: NotionErrorCode;
  /** For `rate_limited`: the wait Notion asked for, in milliseconds. */
  readonly retryAfterMs: number | undefined;

  constructor(code: NotionErrorCode, message: string, retryAfterMs?: number) {
    super(message);
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Notion's API with one Connection's access token. */
export interface NotionApi {
  /** What the integration sees, of one kind: pages or the tables of databases. */
  search(kind: "page" | "data_source", cursor?: string): Promise<NotionList<NotionPage | NotionDataSource>>;
  /** #252: the pages the integration sees, the most recently edited first: what the incremental cycle reads. */
  searchEditedPages(cursor?: string): Promise<NotionList<NotionPage>>;
  page(pageId: string): Promise<NotionPage>;
  database(databaseId: string): Promise<NotionDatabase>;
  block(blockId: string): Promise<NotionBlock>;
  blockChildren(blockId: string, cursor?: string): Promise<NotionList<NotionBlock>>;
  /** The rows of a table of a database, by creation time, from `createdOnOrAfter` when given. */
  queryDataSource(
    dataSourceId: string,
    options: { cursor?: string | undefined; createdOnOrAfter?: string | undefined },
  ): Promise<NotionQueryPage>;
}
