// Google Drive's API v3 and the Sheets API v4 (#253), as the Connectors read them: the part of their objects the
// connector uses, in Google's own JSON shape (camelCase). The adapter speaks HTTP; nothing here is a type of an SDK.
// Every method rejects with `DriveApiError` when Google did not give what was asked; the token never appears in an
// error.

/** A file or a folder of Drive. `size` is the bytes of a stored file; a Google Doc, Slides or Sheet has none. */
export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  /** Bytes, as Google gives them (a string of digits); absent for Google's own formats and for folders. */
  size?: string | undefined;
  webViewLink?: string | undefined;
  modifiedTime?: string | undefined;
  /** The shared drive the file is in; absent for one outside of shared drives (My Drive, shared with the account). */
  driveId?: string | undefined;
  /** The folder the file is in: Drive gives a file one parent at most, none for a folder shared with the account. */
  parents?: string[] | undefined;
  trashed: boolean;
};

/**
 * #254: one entry of Drive's changes (`changes.list`): the file as it is now, or `removed` when it left the account's
 * reach (deleted for good, or no longer shared with it). A file in the trash is not removed: it comes `trashed`.
 */
export type DriveChange = { fileId: string; removed: boolean; file?: DriveFile | undefined };

/**
 * #254: a page of Drive's changes, the oldest first. `nextPageToken` while more pages are left; the last page gives
 * `newStartPageToken`, the token of the changes from then on.
 */
export type DriveChangePage =
  | { changes: DriveChange[]; nextPageToken: string; newStartPageToken?: undefined }
  | { changes: DriveChange[]; nextPageToken?: undefined; newStartPageToken: string };

/** A shared drive: its id is also the id of its top folder. */
export type SharedDrive = { id: string; name: string };

/** A page of a list: `nextPageToken` is there while more pages are left. */
export type DriveList<T> = { items: T[]; nextPageToken: string | undefined };

/** A tab of a Google Sheet. */
type SheetTab = { title: string };

/**
 * Why Google did not give it: the token refused (`unauthorized`); the file missing, trashed or not visible to the
 * account (`not_found`); still rate limited after the waits the client sleeps itself (`rate_limited`, with the wait
 * to sleep now); a Doc or Slides past what Google exports (`too_large`); a list Google says it could not search to
 * its end (`incomplete_search`); a call Google refuses for want of membership in a shared drive, when the client has
 * no other way to go on (`membership_required`); a page token of the changes Google no longer takes, or of a shared
 * drive the account left (`cursor_invalid`, #254); Google down (`unavailable`). `rate_limited` and `unavailable` are
 * worth another attempt later.
 */
export type DriveErrorCode =
  | "unauthorized"
  | "not_found"
  | "rate_limited"
  | "too_large"
  | "incomplete_search"
  | "membership_required"
  | "cursor_invalid"
  | "unavailable";

export class DriveApiError extends Error {
  override name = "DriveApiError";
  readonly code: DriveErrorCode;
  /** For `rate_limited`: the wait to sleep before the next call, in milliseconds. */
  readonly retryAfterMs: number | undefined;

  constructor(code: DriveErrorCode, message: string, retryAfterMs?: number) {
    super(message);
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Google Drive and Sheets with one Connection's access token. */
export interface DriveApi {
  /** The shared drives the account is a member of. */
  sharedDrives(pageToken?: string): Promise<DriveList<SharedDrive>>;
  sharedDrive(driveId: string): Promise<SharedDrive>;
  /** The folders at the top of the account's My Drive. */
  myDriveFolders(pageToken?: string): Promise<DriveList<DriveFile>>;
  /** The folders shared with the account, wherever their owner keeps them. */
  sharedFolders(pageToken?: string): Promise<DriveList<DriveFile>>;
  /**
   * What a folder holds, out of the trash, searched in the folder's own drive: the shared drive `driveId` when the
   * account is a member of it, every drive when it is not (a folder shared with the account directly), or the
   * account's files outside of shared drives when it is undefined.
   */
  children(folderId: string, driveId: string | undefined, pageToken?: string): Promise<DriveList<DriveFile>>;
  file(fileId: string): Promise<DriveFile>;
  /** A Google Doc or Slides exported as text in `mimeType`. */
  exportText(fileId: string, mimeType: "text/markdown" | "text/plain"): Promise<string>;
  /** The bytes of a stored file. */
  download(fileId: string): Promise<Uint8Array>;
  /** #254: the page token of the changes from now on: of the account's own files, or of the shared drive `driveId`. */
  startPageToken(driveId: string | undefined): Promise<string>;
  /**
   * #254: a page of the changes from `pageToken` on, the files of every drive included: of the account's own files and
   * the shared drives' items it reaches, or of the shared drive `driveId` only.
   */
  changes(pageToken: string, driveId: string | undefined): Promise<DriveChangePage>;
  /** The tabs of a Google Sheet, in order. */
  sheetTabs(spreadsheetId: string): Promise<SheetTab[]>;
  /** The rows `1` to `lastRow` of a tab, as Google shows them; the empty ones at the end are left out. */
  sheetRows(spreadsheetId: string, tab: string, lastRow: number): Promise<string[][]>;
}
