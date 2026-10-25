import { z } from "zod";
import {
  type DriveApi,
  DriveApiError,
  type DriveChange,
  type DriveErrorCode,
  type DriveFile,
  type DriveList,
  type SharedDrive,
} from "../ports/drive-api.ts";
import { guardedRequest, NoAnswer } from "./guarded-request.ts";

/** Which of Google's APIs a call went to, as the metric counts it. */
type GoogleApi = "drive" | "sheets";

export type HttpDriveApiOptions = {
  /** The Drive API's origin (`https://www.googleapis.com`) and the Sheets API's (`https://sheets.googleapis.com`). */
  driveUrl: string;
  sheetsUrl: string;
  /** The Connection's access token, read from the vault: never logged nor put in an error. */
  token: string;
  /**
   * The least time between two calls of this client, per API: the Sheets API allows 60 reads a minute per user, far
   * fewer than Drive.
   */
  minIntervalMs: Record<GoogleApi, number>;
  /** How many times one call waits out a refusal for going too fast before it gives up as rate limited. */
  maxRateLimitWaits: number;
  /**
   * The longest wait the client sleeps itself. A longer one, or one past `maxRateLimitWaits`, gives up as rate limited
   * with the wait, for the sync's workflow to sleep instead of holding an activity.
   */
  maxInlineWaitMs: number;
  timeoutMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /**
   * #316: runs before each request leaves, a repetition after a 429 and a redirect included (`guardedRequest`); what it
   * throws ends the call before anything is sent, as the sync's check that its Connection was not removed meanwhile.
   */
  beforeEachCall: () => Promise<void>;
  /** Counts each answer of Google by API and result (`agora.drive.calls`). */
  recordCall: (api: GoogleApi, result: "ok" | DriveErrorCode) => void;
};

// The fields of a file the connector reads; Google gives only the fields asked for.
const FILE_FIELDS = "id,name,mimeType,size,webViewLink,modifiedTime,driveId,trashed";
// Google's own most per page: 1,000 files, 100 shared drives, 1,000 changes.
const FILES_PER_PAGE = "1000";
const CHANGES_PER_PAGE = "1000";
const DRIVES_PER_PAGE = "100";
// The first wait when Google refuses for going too fast without a `Retry-After`, doubled at each refusal, as Google's
// guide to exponential backoff says.
const FIRST_BACKOFF_MS = 1_000;
// The reasons of a 403 that are a quota, not a permission: Google asks to wait and call again.
const QUOTA_REASONS = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "dailyLimitExceeded",
  "quotaExceeded",
  "sharingRateLimitExceeded",
]);

/** A value in a query of `files.list`: between single quotes, with a quote or a backslash escaped. */
const quoted = (value: string) => `'${value.replace(/[\\']/g, (char) => `\\${char}`)}'`;

/**
 * Google Drive's API v3 and the Sheets API v4 over HTTP (#253), with one Connection's token. Calls to each API are
 * spaced by its `minIntervalMs`. A 429, or a 403 of a quota, waits what `Retry-After` says, or else one second
 * doubled at each refusal, and calls again, up to `maxInlineWaitMs`. Every list is read to its last page by the
 * caller; files in shared drives are included.
 */
export function createHttpDriveApi(options: HttpDriveApiOptions): DriveApi {
  const bases: Record<GoogleApi, string> = {
    drive: `${options.driveUrl.replace(/\/+$/, "")}/drive/v3`,
    sheets: `${options.sheetsUrl.replace(/\/+$/, "")}/v4`,
  };
  const nextSlot: Record<GoogleApi, number> = { drive: 0, sheets: 0 };

  async function waitForSlot(api: GoogleApi): Promise<void> {
    const now = options.now();
    const start = Math.max(now, nextSlot[api]);
    nextSlot[api] = start + options.minIntervalMs[api];
    if (start > now) await options.sleep(start - now);
  }

  /**
   * `refusal` reads a refusal of this call before the others, for a code that is the call's own (a page token of the
   * changes Google no longer takes).
   */
  async function call(
    api: GoogleApi,
    path: string,
    params: Record<string, string> = {},
    refusal?: (status: number, reasons: string[]) => DriveErrorCode | undefined,
  ): Promise<Response> {
    const query = new URLSearchParams(params).toString();
    const url = `${bases[api]}${path}${query === "" ? "" : `?${query}`}`;
    for (let waits = 0; ; waits++) {
      await waitForSlot(api);
      let response: Response;
      try {
        response = await guardedRequest(url, {
          method: "GET",
          headers: { authorization: `Bearer ${options.token}` },
          signal: AbortSignal.timeout(options.timeoutMs),
          beforeEachCall: options.beforeEachCall,
        });
      } catch (error) {
        if (!(error instanceof NoAnswer)) throw error;
        options.recordCall(api, "unavailable");
        throw new DriveApiError("unavailable", `Google did not answer GET ${path}`);
      }
      if (response.ok) {
        options.recordCall(api, "ok");
        return response;
      }
      const { reasons, message } = await errorOf(response);
      if (response.status === 429 || (response.status === 403 && reasons.some((reason) => QUOTA_REASONS.has(reason)))) {
        options.recordCall(api, "rate_limited");
        const waitMs = retryAfterMs(response) ?? FIRST_BACKOFF_MS * 2 ** waits;
        if (waits >= options.maxRateLimitWaits || waitMs > options.maxInlineWaitMs) {
          throw new DriveApiError("rate_limited", `Google is still rate limiting GET ${path}`, waitMs);
        }
        await options.sleep(waitMs);
        continue;
      }
      const failure = refusal?.(response.status, reasons) ?? failureOf(response.status, reasons, message);
      if (failure === undefined) {
        // Any other refusal is a call of ours Google does not take, such as a malformed query: a bug.
        throw new Error(`Google refused GET ${path}: ${response.status} ${reasons.join(",")}`);
      }
      options.recordCall(api, failure);
      throw new DriveApiError(failure, `Google gave nothing for GET ${path} (${response.status} ${reasons.join(",")})`);
    }
  }

  /** Google's answer in the port's shape; one that is not is an API that changed under the version. */
  async function read<T>(schema: z.ZodType<T>, response: Response, path: string): Promise<T> {
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new Error(`Google answered ${path} in a shape the connector does not read`);
    return parsed.data;
  }

  async function files(params: Record<string, string>, pageToken: string | undefined): Promise<DriveList<DriveFile>> {
    const response = await call("drive", "/files", {
      ...params,
      fields: `nextPageToken,incompleteSearch,files(${FILE_FIELDS})`,
      pageSize: FILES_PER_PAGE,
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    const list = await read(FileListSchema, response, "/files");
    // `files.list`: an incomplete search "might" leave results out. The connector lists each folder in its own drive
    // when it can, as Google suggests; whenever it still happens, the list is not taken as all there is.
    if (list.incompleteSearch)
      throw new DriveApiError("incomplete_search", "Google did not search GET /files to its end");
    return { items: list.files, nextPageToken: list.nextPageToken };
  }

  const FOLDER_ONLY = "mimeType = 'application/vnd.google-apps.folder' and trashed = false";

  async function sharedDrives(pageToken: string | undefined): Promise<DriveList<SharedDrive>> {
    const response = await call("drive", "/drives", {
      pageSize: DRIVES_PER_PAGE,
      fields: "nextPageToken,drives(id,name)",
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    const list = await read(DriveListSchema, response, "/drives");
    return { items: list.drives, nextPageToken: list.nextPageToken };
  }

  // The shared drives the account is a member of, read once per client: `drives.list` gives only those. A drive
  // Google refused a list in for want of membership is taken out.
  let memberDrives: Promise<Set<string>> | undefined;
  async function readMemberDrives(): Promise<Set<string>> {
    const ids = new Set<string>();
    let pageToken: string | undefined;
    do {
      const page = await sharedDrives(pageToken);
      for (const drive of page.items) ids.add(drive.id);
      pageToken = page.nextPageToken;
    } while (pageToken !== undefined);
    return ids;
  }

  return {
    sharedDrives,
    async sharedDrive(driveId) {
      const path = `/drives/${encodeURIComponent(driveId)}`;
      return read(SharedDriveSchema, await call("drive", path, { fields: "id,name" }), path);
    },
    myDriveFolders(pageToken) {
      return files({ corpora: "user", q: `'root' in parents and ${FOLDER_ONLY}` }, pageToken);
    },
    sharedFolders(pageToken) {
      return files({ corpora: "user", q: `sharedWithMe = true and ${FOLDER_ONLY}` }, pageToken);
    },
    async children(folderId, driveId, pageToken) {
      const q = `${quoted(folderId)} in parents and trashed = false`;
      // `allDrives` only when nothing narrower can list the folder: Google may search it only in part
      // (`incompleteSearch`) and asks to narrow to `user` or `drive`. A folder outside of shared drives is listed in
      // the account's own files.
      if (driveId === undefined) return files({ corpora: "user", q }, pageToken);
      memberDrives ??= readMemberDrives();
      const members = await memberDrives;
      if (members.has(driveId)) {
        try {
          return await files({ corpora: "drive", driveId, q }, pageToken);
        } catch (error) {
          if (!(error instanceof DriveApiError && error.code === "membership_required")) throw error;
          // A page token of the drive's list goes on in no other corpus: the list is not taken as all there is.
          if (pageToken !== undefined) throw error;
          members.delete(driveId);
        }
      }
      // `corpora=drive` requires membership (`teamDriveMembershipRequired`): a folder shared with the account directly
      // from a shared drive it is not in is listed across every drive, by its parent; still never taken as complete
      // when Google says the search was not.
      return files({ corpora: "allDrives", q }, pageToken);
    },
    async file(fileId) {
      const path = `/files/${encodeURIComponent(fileId)}`;
      return read(DriveFileSchema, await call("drive", path, { fields: FILE_FIELDS, supportsAllDrives: "true" }), path);
    },
    async exportText(fileId, mimeType) {
      const path = `/files/${encodeURIComponent(fileId)}/export`;
      const response = await call("drive", path, { mimeType, supportsAllDrives: "true" });
      return response.text();
    },
    async download(fileId) {
      const path = `/files/${encodeURIComponent(fileId)}`;
      const response = await call("drive", path, { alt: "media", supportsAllDrives: "true" });
      return new Uint8Array(await response.arrayBuffer());
    },
    async startPageToken(driveId) {
      const path = "/changes/startPageToken";
      const params = { supportsAllDrives: "true", ...(driveId === undefined ? {} : { driveId }) };
      return (await read(StartPageTokenSchema, await call("drive", path, params), path)).startPageToken;
    },
    async changes(pageToken, driveId) {
      const response = await call(
        "drive",
        "/changes",
        {
          pageToken,
          pageSize: CHANGES_PER_PAGE,
          fields: `nextPageToken,newStartPageToken,changes(changeType,fileId,removed,file(${FILE_FIELDS},parents))`,
          supportsAllDrives: "true",
          includeItemsFromAllDrives: "true",
          includeRemoved: "true",
          ...(driveId === undefined ? {} : { driveId }),
        },
        changesRefusal,
      );
      const page = await read(ChangeListSchema, response, "/changes");
      // A change of a shared drive itself (its name, its settings) is no file's: the cycle reads files, as Dust does.
      const changes = page.changes.flatMap((change): DriveChange[] =>
        "fileId" in change ? [{ fileId: change.fileId, removed: change.removed, file: change.file }] : [],
      );
      if (page.nextPageToken !== undefined) return { changes, nextPageToken: page.nextPageToken };
      // `changes.list`: `newStartPageToken` "is present only when the current list has been fully read". With neither
      // token, the list is not taken as read to its end.
      if (page.newStartPageToken === undefined) {
        throw new DriveApiError("unavailable", "Google gave GET /changes without the token of a next page");
      }
      return { changes, newStartPageToken: page.newStartPageToken };
    },
    async sheetTabs(spreadsheetId) {
      const path = `/spreadsheets/${encodeURIComponent(spreadsheetId)}`;
      const answer = await read(
        SpreadsheetSchema,
        await call("sheets", path, { fields: "sheets.properties.title" }),
        path,
      );
      return answer.sheets.map((sheet) => ({ title: sheet.properties.title }));
    },
    async sheetRows(spreadsheetId, tab, lastRow) {
      // A1 notation: the tab's name between single quotes, a quote doubled.
      const range = `'${tab.replaceAll("'", "''")}'!1:${lastRow}`;
      const path = `/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`;
      const answer = await read(ValueRangeSchema, await call("sheets", path, { majorDimension: "ROWS" }), path);
      return answer.values;
    },
  };
}

/**
 * The reasons Google gives for a refusal (`notFound`, `userRateLimitExceeded`, …) and its message, empty when the body
 * has none.
 */
async function errorOf(response: Response): Promise<{ reasons: string[]; message: string }> {
  const parsed = ErrorSchema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) return { reasons: [], message: "" };
  return { reasons: parsed.data.error.errors.map((error) => error.reason), message: parsed.data.error.message };
}

/**
 * The 403 past the 10 MB that `files.export` exports. Google's documentation names no body for it: the reason
 * `exportSizeLimitExceeded` is what Google answers in the wild, and the message is what the Dust connector looks for
 * (temporal/file/handle_google_drive_export.ts, commit 8320e01b96ba8533f2771360004e50733a2682db). Either one is taken; a
 * body with neither is a 403 of a permission, and the file fails as not found without stopping the sync.
 */
const exportTooLarge = (reasons: string[], message: string) =>
  reasons.includes("exportSizeLimitExceeded") || /too large to be exported/i.test(message);

/** What a refusal means for the sync, or undefined for one that is a bug of ours. */
function failureOf(status: number, reasons: string[], message: string): DriveErrorCode | undefined {
  if (status === 401) return "unauthorized";
  if (status === 403 && exportTooLarge(reasons, message)) return "too_large";
  if (status === 403 && reasons.includes("teamDriveMembershipRequired")) return "membership_required";
  // 403 of a permission (the file not shared, not downloadable, not exportable) and 404: not the account's to read.
  if (status === 403 || status === 404) return "not_found";
  if (status >= 500) return "unavailable";
  return undefined;
}

/**
 * #254: a refusal of `changes.list` that says its page token leads nowhere. The Drive API's documentation says a start
 * page token "doesn't expire" (`changes.getStartPageToken`) and shows no body for one Google no longer takes: a 400
 * (`invalid`, the `pageToken` parameter, as Google answers in the wild) or a 410 is taken as such. So are a shared drive
 * Google no longer finds (404) and one the account left (403 `teamDriveMembershipRequired`): the selection is read
 * again, without the drive.
 */
function changesRefusal(status: number, reasons: string[]): DriveErrorCode | undefined {
  if (status === 400 || status === 410 || status === 404) return "cursor_invalid";
  if (status === 403 && reasons.includes("teamDriveMembershipRequired")) return "cursor_invalid";
  return undefined;
}

/** The `Retry-After` of the answer, in seconds, when Google sent one. */
function retryAfterMs(response: Response): number | undefined {
  const seconds = Number(response.headers.get("retry-after") ?? Number.NaN);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

// The part of Google's objects the connector reads (ports/drive-api.ts); the fields it does not know stay out.

const DriveFileSchema: z.ZodType<DriveFile> = z.object({
  id: z.string(),
  name: z.string(),
  mimeType: z.string(),
  size: z.string().optional(),
  webViewLink: z.string().optional(),
  modifiedTime: z.string().optional(),
  driveId: z.string().optional(),
  parents: z.array(z.string()).optional(),
  trashed: z.boolean().catch(false),
});

const FileListSchema = z.object({
  files: z.array(DriveFileSchema),
  nextPageToken: z.string().optional(),
  incompleteSearch: z.boolean().default(false),
});

const SharedDriveSchema: z.ZodType<SharedDrive> = z.object({ id: z.string(), name: z.string() });

const DriveListSchema = z.object({
  drives: z.array(SharedDriveSchema).catch([]),
  nextPageToken: z.string().optional(),
});

const StartPageTokenSchema = z.object({ startPageToken: z.string() });

// `changes.list`: an entry of `changeType: "drive"` is a shared drive's own, and names no file
// (https://developers.google.com/workspace/drive/api/reference/rest/v3/changes); only a file's must carry `fileId`. A
// kind of change Google adds later is no file's either.
const ChangeSchema = z.union([
  z.object({
    changeType: z.literal("file"),
    fileId: z.string(),
    removed: z.boolean().catch(false),
    file: DriveFileSchema.optional(),
  }),
  z.object({ changeType: z.string().refine((type) => type !== "file") }),
]);

const ChangeListSchema = z.object({
  changes: z.array(ChangeSchema),
  nextPageToken: z.string().optional(),
  newStartPageToken: z.string().optional(),
});

const SpreadsheetSchema = z.object({ sheets: z.array(z.object({ properties: z.object({ title: z.string() }) })) });

// An empty range has no `values` at all; a cell Google shows as a number or a boolean is read as written.
const ValueRangeSchema = z.object({
  values: z.array(z.array(z.union([z.string(), z.number(), z.boolean()]).transform(String))).default([]),
});

const ErrorSchema = z.object({
  error: z.object({ message: z.string().catch(""), errors: z.array(z.object({ reason: z.string() })).catch([]) }),
});
