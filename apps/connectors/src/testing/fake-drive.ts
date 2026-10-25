import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";

// #253: Google Drive's API v3 and the Sheets API v4 at the edge of the network, for the Connectors' tests: a real HTTP
// server that answers from responses in the APIs' format. The account of `drive/acme-drive.json` is the starting point:
// folders of My Drive, a folder shared with the account, a shared drive, Docs, Slides, a Sheet with two tabs, files
// of each type the Library takes and of types it does not. A test adds files, makes the next calls answer 429 or 403
// of quota, or changes the token. Any route or query it does not know fails loudly.

type Json = Record<string, unknown>;

const RecordedFile = z.looseObject({
  id: z.string(),
  name: z.string(),
  mimeType: z.string(),
  parents: z.array(z.string()).optional(),
  driveId: z.string().optional(),
  sharedWithMeTime: z.string().optional(),
  trashed: z.boolean(),
});
type RecordedFile = z.infer<typeof RecordedFile>;

const RecordedSpreadsheet = z.looseObject({
  sheets: z.array(z.looseObject({ properties: z.looseObject({ title: z.string() }) })),
  values: z.record(z.string(), z.array(z.array(z.string()))),
});
type RecordedSpreadsheet = z.infer<typeof RecordedSpreadsheet>;

const RecordedAccount = z.object({
  about: z.object({ rootFolderId: z.string() }),
  drives: z.array(z.looseObject({ id: z.string(), name: z.string() })),
  files: z.array(RecordedFile),
  exports: z.record(z.string(), z.record(z.string(), z.string())),
  media: z.record(z.string(), z.string()),
  spreadsheets: z.record(z.string(), RecordedSpreadsheet),
});

const RecordedErrors = z.record(z.string(), z.object({ error: z.looseObject({ code: z.number() }) }));

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./drive/${name}`, import.meta.url), "utf8"));

const ERRORS = RecordedErrors.parse(fixture("errors.json"));

const FOLDER = "application/vnd.google-apps.folder";

/** The ids of the recorded account, by what they are. */
export const ACME_DRIVE = {
  myDrive: "0AAcmeMyDrive000000Uk9PVA",
  engineering: "0AEngineering000000Uk9PVA",
  handbook: "1Handbook0000000000000000folder",
  vacation: "1VacationPolicy0000000000000doc",
  holidays: "1Holidays0000000000000000folder",
  calendar: "1HolidayCalendar00000000slides",
  offices: "1RegionalOffices000000000sheet",
  benefits: "1Benefits00000000000000000pdf",
  contract: "1Contract0000000000000000docx",
  onboarding: "1Onboarding00000000000000pptx",
  desks: "1Desks000000000000000000000csv",
  offsite: "1OffsiteNotes0000000000000md",
  parking: "1Parking00000000000000000txt",
  photo: "1TeamPhoto000000000000000png",
  allHands: "1AllHands0000000000000000m4a",
  deploy: "1DeployScript00000000000000py",
  scan: "1ScannedArchive00000000000pdf",
  oldPolicy: "1OldPolicy00000000000000doc",
  board: "1Board000000000000000000folder",
  minutes: "1BoardMinutes00000000000000doc",
  looseNote: "1LooseNote0000000000000000doc",
  partners: "1Partners00000000000000folder",
  partnerTerms: "1PartnerTerms000000000000doc",
  runbooks: "1Runbooks0000000000000folder",
  onCall: "1OnCall0000000000000000000doc",
} as const;

/** How the next calls are refused for going too fast: 429, or Google's 403 of a user's quota, with or without a wait. */
type RateLimit = { times: number; status: 429 | 403; retryAfter: string | undefined };

/**
 * One entry of the account's changes (#254), as `changes.list` gives them: the file it is about, the shared drive it
 * was in, and whether it left the list (deleted, or out of the account's reach); or a change of a shared drive itself,
 * which names no file. The entry's place is its page token.
 */
type RecordedChange =
  | { fileId: string; driveId: string | undefined; removed: boolean }
  | { fileId?: undefined; sharedDrive: string };

export class FakeDrive {
  /** Every call, as `METHOD /path`, in order: the refusals included. */
  readonly calls: string[] = [];
  readonly #rootFolderId: string;
  readonly #drives: Json[];
  readonly #files: RecordedFile[];
  readonly #exports: Record<string, Record<string, string>>;
  readonly #media: Record<string, string>;
  readonly #spreadsheets: Record<string, RecordedSpreadsheet>;
  readonly #tooLargeToExport = new Map<string, "export_too_large" | "export_too_large_by_message">();
  readonly #incompleteIn = new Set<string>();
  /** Shared drives the account is listed as a member of but whose lists Google refuses, from the first page or after. */
  readonly #membershipRefused = new Map<string, "first_page" | "next_pages">();
  /** The account's changes, oldest first: a page token holds the index of the next one to give. */
  readonly #changes: RecordedChange[] = [];
  /** The generation of the page tokens Google still takes: a token of an older one is refused. */
  #changesEpoch = 0;
  /** A page of changes comes with neither `nextPageToken` nor `newStartPageToken`. */
  #changeTokensDropped = false;
  /** The minutes past 2026-10-10 10:00 of the last edit, so each edit has a later `modifiedTime`. */
  #editMinutes = 0;
  #token: string;
  /** The files the account of the token does not see (#255): the account an Owner reconnected with is another one. */
  #unseen = new Set<string>();
  #pageSize: number;
  #rateLimited: RateLimit | undefined;
  /** #317: Google down, every call answering 503, until the test brings it back. */
  #down = false;
  /** The lists of changes waiting to be released, while `holdChanges` holds them. */
  #heldChanges: (() => void)[] | undefined;
  /** The file whose next download `holdDownloadOf` holds, and the release of that download once it arrived. */
  #heldDownload: { fileId: string; release: (() => void) | undefined } | undefined;
  #url = "";
  readonly #server = createServer((request, response) => {
    void this.#answer(request, response);
  });

  /** `pageSize` is the most a list gives at a time, whatever the call asks, so a test sees the page tokens at work. */
  constructor(options: { token: string; pageSize?: number }) {
    const account = RecordedAccount.parse(fixture("acme-drive.json"));
    this.#rootFolderId = account.about.rootFolderId;
    this.#drives = account.drives;
    this.#files = account.files;
    this.#exports = account.exports;
    this.#media = account.media;
    this.#spreadsheets = account.spreadsheets;
    this.#token = options.token;
    this.#pageSize = options.pageSize ?? 1000;
  }

  /** Both APIs answer here: the Drive API under `/drive/v3` and the Sheets API under `/v4`. */
  get url(): string {
    return this.#url;
  }

  async start(): Promise<this> {
    this.#server.listen(0, "127.0.0.1");
    await once(this.#server, "listening");
    const address = this.#server.address();
    if (address === null || typeof address === "string") throw new Error("FakeDrive: not listening on a TCP port");
    this.#url = `http://127.0.0.1:${address.port}`;
    return this;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    this.#server.close();
    await once(this.#server, "close");
  }

  /** #317: from now on every call answers 503, as Google down does, until `comeBack`. */
  goDown(): this {
    this.#down = true;
    return this;
  }

  /** #317: Google answers again. */
  comeBack(): this {
    this.#down = false;
    return this;
  }

  /**
   * From now on, Google takes `token` and no other (#255): the token of another account, with which an Owner
   * reconnected the Connection, and which does not see the files `unseen`.
   */
  switchAccount(token: string, options: { unseen?: string[] } = {}): this {
    this.#token = token;
    this.#unseen = new Set(options.unseen);
    return this;
  }

  /**
   * From now on, a list of changes, the cycle's look at Drive (#254), waits until `releaseChanges`, and then answers with
   * what Drive holds by then: a test changes Drive while the cycle is known to stand at its start, so one cycle sees
   * every change.
   */
  holdChanges(): this {
    this.#heldChanges = [];
    return this;
  }

  /** How many lists of changes wait to be released. */
  get heldChanges(): number {
    return this.#heldChanges?.length ?? 0;
  }

  /** The lists held so far go on, and the next ones are no longer held. */
  releaseChanges(): this {
    const held = this.#heldChanges ?? [];
    this.#heldChanges = undefined;
    for (const release of held) release();
    return this;
  }

  /**
   * #316: the next download of the file waits until `redirectHeldDownload`, which answers it with a 307 to the same
   * address, as Google sends a download on to where its content is.
   */
  holdDownloadOf(fileId: string): this {
    this.#heldDownload = { fileId, release: undefined };
    return this;
  }

  /** Whether a download held by `holdDownloadOf` arrived and waits. */
  get holdingDownload(): boolean {
    return this.#heldDownload?.release !== undefined;
  }

  /** The held download is answered with a 307, and the next ones are no longer held. */
  redirectHeldDownload(): this {
    const release = this.#heldDownload?.release;
    if (release === undefined) throw new Error("FakeDrive: no download is held");
    this.#heldDownload = undefined;
    release();
    return this;
  }

  /** From now on, Google refuses the Connection's token, as it does once the Owner revokes the access. */
  refuseToken(): this {
    this.#token = "a token the Connection does not have";
    return this;
  }

  /**
   * The access token expired, and Google takes only `token` from now on, the one the vault got for it from Google's
   * OAuth server with the refresh token (#254).
   */
  renewToken(token: string): this {
    this.#token = token;
    return this;
  }

  /**
   * The next `times` calls are refused for going too fast: 429 by default, or the 403 `userRateLimitExceeded` of a
   * user's quota; with `Retry-After` in seconds when given, which Google does not always send.
   */
  rateLimitNext(times: number, options: { status?: 429 | 403; retryAfterSeconds?: number } = {}): this {
    this.#rateLimited = {
      times,
      status: options.status ?? 429,
      retryAfter: options.retryAfterSeconds === undefined ? undefined : String(options.retryAfterSeconds),
    };
    return this;
  }

  /**
   * The export of the file answers the 403 Google gives past its 10 MB of export, which its documentation does not
   * show: by default with the reason `exportSizeLimitExceeded`, or with `body: "message"` only with the message the
   * Dust connector looks for ("This file is too large to be exported") and another reason.
   */
  tooLargeToExport(fileId: string, options: { body?: "reason" | "message" } = {}): this {
    this.#tooLargeToExport.set(fileId, options.body === "message" ? "export_too_large_by_message" : "export_too_large");
    return this;
  }

  /**
   * From now on, a list of files in one of `corpora` answers `incompleteSearch: true`, as Google may when it could not
   * search every drive of `allDrives`, and gives no file.
   */
  incompleteSearchIn(...corpora: ("user" | "drive" | "allDrives")[]): this {
    for (const corpus of corpora) this.#incompleteIn.add(corpus);
    return this;
  }

  /**
   * The files are moved to the shared drive `driveId`, which the account is not a member of: a folder shared with the
   * account directly stays shared with it, but a list in that drive (`corpora=drive`) is refused with Google's 403
   * `teamDriveMembershipRequired`.
   */
  moveToDriveNotJoined(driveId: string, ...fileIds: string[]): this {
    if (this.#drives.some((each) => each.id === driveId)) throw new Error(`FakeDrive: the account is in ${driveId}`);
    for (const id of fileIds) {
      const found = this.#files.find((each) => each.id === id);
      if (!found) throw new Error(`FakeDrive: no file ${id}`);
      found.driveId = driveId;
    }
    return this;
  }

  /**
   * Google still lists the account as a member of the shared drive `driveId`, but refuses a list in it with the 403
   * `teamDriveMembershipRequired`, as when the account was removed in between: from the first page, or only from the
   * second on.
   */
  refuseMembershipOf(driveId: string, options: { from?: "first_page" | "next_pages" } = {}): this {
    this.#membershipRefused.set(driveId, options.from ?? "first_page");
    return this;
  }

  /** A Google Doc in `parentId`, exported as `markdown`; in the shared drive `driveId`, when given. */
  addDoc(doc: { id: string; name: string; parentId: string; markdown: string; driveId?: string }): this {
    this.#files.push({
      kind: "drive#file",
      id: doc.id,
      name: doc.name,
      mimeType: "application/vnd.google-apps.document",
      parents: [doc.parentId],
      ...(doc.driveId === undefined ? {} : { driveId: doc.driveId }),
      webViewLink: `https://docs.google.com/document/d/${doc.id}/edit?usp=drivesdk`,
      modifiedTime: "2026-10-01T10:00:00.000Z",
      trashed: false,
    });
    this.#exports[doc.id] = { "text/markdown": doc.markdown };
    return this.#changed(doc.id);
  }

  /** The Doc's text is now `markdown`, with a later `modifiedTime`. */
  editDoc(id: string, markdown: string): this {
    const found = this.#file(id);
    found.modifiedTime = this.#nextEditTime();
    this.#exports[id] = { ...this.#exports[id], "text/markdown": markdown };
    return this.#changed(id);
  }

  /**
   * The file or the folder goes to the trash. As in Drive, what a folder holds goes with it, and the change list has an
   * entry for the folder only.
   */
  trash(id: string): this {
    for (const each of [this.#file(id), ...this.#under(id)]) each.trashed = true;
    return this.#changed(id);
  }

  /** The file or the folder comes back from the trash, with what it holds. */
  restore(id: string): this {
    for (const each of [this.#file(id), ...this.#under(id)]) each.trashed = false;
    return this.#changed(id);
  }

  /**
   * The file or the folder is deleted for good, with what a folder holds; the change list says it was removed, with an
   * entry for it only.
   */
  delete(id: string): this {
    const found = this.#file(id);
    const gone = new Set([id, ...this.#under(id).map((each) => each.id)]);
    for (let index = this.#files.length - 1; index >= 0; index--) {
      if (gone.has(this.#files[index]?.id ?? "")) this.#files.splice(index, 1);
    }
    this.#changes.push({ fileId: id, driveId: found.driveId, removed: true });
    return this;
  }

  /** The file or the folder moves into the folder `parentId`; what a folder holds moves with it, without entries. */
  move(id: string, parentId: string): this {
    this.#file(id).parents = [parentId];
    return this.#changed(id);
  }

  /**
   * The shared drive `driveId` itself changed (its name, its settings): the change list has an entry of
   * `changeType: "drive"`, which names the drive and no file ([Change](https://developers.google.com/workspace/drive/api/reference/rest/v3/changes)).
   */
  renameSharedDrive(driveId: string): this {
    const found = this.#drives.find((each) => each.id === driveId);
    if (!found) throw new Error(`FakeDrive: no shared drive ${driveId}`);
    found.name = `${String(found.name)} (renamed)`;
    this.#changes.push({ sharedDrive: driveId });
    return this;
  }

  /**
   * Google no longer takes any page token of the changes given so far, as it may for one it lost: the Drive API's
   * documentation says a start page token does not expire, and shows no refusal of one (#254).
   */
  expireChangeTokens(): this {
    this.#changesEpoch += 1;
    return this;
  }

  /**
   * From now on, a page of changes comes with neither `nextPageToken` nor `newStartPageToken`, which the Drive API's
   * documentation says one of them always is: a list the Connectors must not take as read to its end.
   */
  dropChangeTokens(): this {
    this.#changeTokensDropped = true;
    return this;
  }

  /** A page token of the changes: its generation and the index of the next change to give. */
  #changesToken(index: number): string {
    return `${this.#changesEpoch}:${index}`;
  }

  #file(id: string): RecordedFile {
    const found = this.#files.find((each) => each.id === id);
    if (!found) throw new Error(`FakeDrive: no file ${id}`);
    return found;
  }

  /** Everything under the folder `id`, at any depth. */
  #under(id: string): RecordedFile[] {
    const children = this.#files.filter((each) => each.parents?.includes(id));
    return children.flatMap((child) => [child, ...this.#under(child.id)]);
  }

  #changed(id: string): this {
    this.#changes.push({ fileId: id, driveId: this.#file(id).driveId, removed: false });
    return this;
  }

  #nextEditTime(): string {
    this.#editMinutes += 1;
    return new Date(Date.UTC(2026, 9, 10, 10, this.#editMinutes)).toISOString();
  }

  /** A folder in `parentId`. */
  addFolder(folder: { id: string; name: string; parentId: string }): this {
    this.#files.push({
      kind: "drive#file",
      id: folder.id,
      name: folder.name,
      mimeType: FOLDER,
      parents: [folder.parentId],
      webViewLink: `https://drive.google.com/drive/folders/${folder.id}`,
      modifiedTime: "2026-10-01T10:00:00.000Z",
      trashed: false,
    });
    return this.#changed(folder.id);
  }

  /** A Google Sheet in `parentId`, with its tabs in order, each one's rows as the Sheets API gives them. */
  addSheet(sheet: { id: string; name: string; parentId: string; tabs: Record<string, string[][]> }): this {
    this.#files.push({
      kind: "drive#file",
      id: sheet.id,
      name: sheet.name,
      mimeType: "application/vnd.google-apps.spreadsheet",
      parents: [sheet.parentId],
      webViewLink: `https://docs.google.com/spreadsheets/d/${sheet.id}/edit?usp=drivesdk`,
      modifiedTime: "2026-10-01T10:00:00.000Z",
      trashed: false,
    });
    this.#spreadsheets[sheet.id] = {
      sheets: Object.entries(sheet.tabs).map(([title, rows], index) => ({
        properties: {
          sheetId: index,
          title,
          index,
          sheetType: "GRID",
          gridProperties: { rowCount: rows.length, columnCount: 26 },
        },
      })),
      values: sheet.tabs,
    };
    return this.#changed(sheet.id);
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    for await (const _ of request) {
      // Every route is a GET: a body is read and dropped.
    }
    const url = new URL(request.url ?? "/", "http://drive");
    const route = `${request.method} ${url.pathname}`;
    this.calls.push(route);
    const held = this.#heldChanges;
    if (route === "GET /drive/v3/changes" && held !== undefined) {
      await new Promise<void>((release) => held.push(release));
    }
    if (this.#down) return error(response, "backend_error");
    if (request.headers.authorization !== `Bearer ${this.#token}`) return error(response, "unauthorized");
    if (this.#rateLimited && this.#rateLimited.times > 0) {
      this.#rateLimited.times -= 1;
      const { status, retryAfter } = this.#rateLimited;
      return error(
        response,
        status === 429 ? "rate_limited" : "user_rate_limited",
        retryAfter === undefined ? {} : { "retry-after": retryAfter },
      );
    }
    const query = url.searchParams;

    if (route === "GET /drive/v3/drives") {
      return send(response, 200, { kind: "drive#driveList", ...this.#page(this.#drives, query, "drives") });
    }
    const drive = /^GET \/drive\/v3\/drives\/([^/]+)$/.exec(route);
    if (drive) {
      const found = this.#drives.find((each) => each.id === decodeURIComponent(drive[1] ?? ""));
      return found ? send(response, 200, found) : error(response, "not_found");
    }
    if (route === "GET /drive/v3/changes/startPageToken") return this.#startPageToken(response, query);
    if (route === "GET /drive/v3/changes") return this.#listChanges(response, query);
    if (route === "GET /drive/v3/files") return this.#list(response, query);
    const exported = /^GET \/drive\/v3\/files\/([^/]+)\/export$/.exec(route);
    if (exported) return this.#export(response, decodeURIComponent(exported[1] ?? ""), query);
    const file = /^GET \/drive\/v3\/files\/([^/]+)$/.exec(route);
    if (file) {
      const found = this.#visible(decodeURIComponent(file[1] ?? ""), query);
      if (!found) return error(response, "not_found");
      if (query.get("alt") !== "media") return send(response, 200, found);
      const hold = this.#heldDownload;
      if (hold?.fileId === found.id && hold.release === undefined) {
        await new Promise<void>((release) => {
          hold.release = release;
        });
        response.writeHead(307, { location: `${this.#url}${request.url ?? ""}` }).end();
        return;
      }
      const media = this.#media[found.id];
      if (media === undefined) return fail(response, `FakeDrive: no media of ${found.id}`);
      response.writeHead(200, { "content-type": found.mimeType }).end(media);
      return;
    }
    const spreadsheet = /^GET \/v4\/spreadsheets\/([^/]+)$/.exec(route);
    if (spreadsheet) {
      const id = decodeURIComponent(spreadsheet[1] ?? "");
      const found = this.#spreadsheets[id];
      if (!found) return error(response, "not_found");
      return send(response, 200, { spreadsheetId: id, sheets: found.sheets });
    }
    const values = /^GET \/v4\/spreadsheets\/([^/]+)\/values\/([^/]+)$/.exec(route);
    if (values) return this.#values(response, decodeURIComponent(values[1] ?? ""), decodeURIComponent(values[2] ?? ""));
    return fail(response, `FakeDrive: unscripted call ${route}`);
  }

  /**
   * `changes.getStartPageToken`: the token of the changes from now on, of the account or of the shared drive `driveId`,
   * which the account must be a member of.
   */
  #startPageToken(response: ServerResponse, query: URLSearchParams): void {
    const driveId = query.get("driveId");
    if (query.get("supportsAllDrives") !== "true") {
      fail(response, "FakeDrive: changes without supportsAllDrives");
      return;
    }
    if (driveId !== null && !this.#drives.some((each) => each.id === driveId)) {
      error(response, "not_found");
      return;
    }
    send(response, 200, { kind: "drive#startPageToken", startPageToken: this.#changesToken(this.#changes.length) });
  }

  /**
   * `changes.list` from `pageToken` on, the oldest first: of the shared drive `driveId`, or, without it, of the
   * account's own files and the shared drives' items it reaches. Each entry carries the file as it is now, or says it
   * was removed. The last page gives `newStartPageToken`, the others `nextPageToken`; as Google, only the fields asked
   * for come back. A page token Google no longer takes is refused with a 400.
   */
  #listChanges(response: ServerResponse, query: URLSearchParams): void {
    const allDrives = query.get("includeItemsFromAllDrives") === "true" && query.get("supportsAllDrives") === "true";
    if (!allDrives) {
      fail(response, "FakeDrive: changes without the items of all drives");
      return;
    }
    const [epoch, index] = (query.get("pageToken") ?? "").split(":").map(Number);
    const token = index ?? Number.NaN;
    if (epoch !== this.#changesEpoch || !Number.isInteger(token) || token < 0 || token > this.#changes.length) {
      error(response, "invalid_page_token");
      return;
    }
    const driveId = query.get("driveId");
    if (driveId !== null && !this.#drives.some((each) => each.id === driveId)) {
      error(response, "not_found");
      return;
    }
    const size = Math.min(Number(query.get("pageSize") ?? "100"), this.#pageSize);
    const fields = query.get("fields") ?? "";
    const page: Json[] = [];
    let next = token;
    for (; next < this.#changes.length && page.length < size; next++) {
      const change = this.#changes[next];
      if (change !== undefined && change.fileId === undefined) {
        // A change of a shared drive is in the account's list.
        if (driveId === null) {
          const drive = this.#drives.find((each) => each.id === change.sharedDrive);
          page.push({ kind: "drive#change", changeType: "drive", removed: false, driveId: change.sharedDrive, drive });
        }
        continue;
      }
      const file = this.#files.find((each) => each.id === change?.fileId);
      if (change === undefined || !this.#inChanges(change, file, driveId)) continue;
      page.push({
        kind: "drive#change",
        changeType: "file",
        fileId: change.fileId,
        removed: change.removed || file === undefined,
        ...(change.driveId === undefined ? {} : { driveId: change.driveId }),
        ...(change.removed || file === undefined ? {} : { file: this.#asked(file, fields) }),
      });
    }
    const last = next >= this.#changes.length;
    send(response, 200, {
      kind: "drive#changeList",
      changes: page,
      ...(this.#changeTokensDropped
        ? {}
        : last
          ? fields.includes("newStartPageToken")
            ? { newStartPageToken: this.#changesToken(this.#changes.length) }
            : {}
          : fields.includes("nextPageToken")
            ? { nextPageToken: this.#changesToken(next) }
            : {}),
    });
  }

  /**
   * Whether a change is in the list of the shared drive `driveId`, or, without it, in the account's own. Google's
   * account list has the shared drives' files "the user has accessed" ([shared drives](https://developers.google.com/workspace/drive/api/guides/enable-shareddrives)):
   * the fake keeps there only those shared with it directly, so a file of a shared drive is seen only in that drive's
   * list.
   */
  #inChanges(
    change: Extract<RecordedChange, { fileId: string }>,
    file: RecordedFile | undefined,
    driveId: string | null,
  ): boolean {
    if (driveId !== null) return change.driveId === driveId;
    return change.driveId === undefined || file?.sharedWithMeTime !== undefined;
  }

  /** The file with only what `fields` asks for of what the cycle reads: `parents` only when asked. */
  #asked(file: RecordedFile, fields: string): Json {
    if (/\bparents\b/.test(fields)) return file;
    const { parents: _, ...rest } = file;
    return rest;
  }

  /** A file the call may see: one of a shared drive only when the call says it supports them. */
  #visible(id: string, query: URLSearchParams): RecordedFile | undefined {
    const found = this.#files.find((each) => each.id === id && !this.#unseen.has(each.id));
    if (found?.driveId !== undefined && query.get("supportsAllDrives") !== "true") return undefined;
    return found;
  }

  /** `files.list`, with the clauses of `q` the Connectors write; any other clause fails loudly. */
  #list(response: ServerResponse, query: URLSearchParams): void {
    const filters: ((file: RecordedFile) => boolean)[] = [(file) => !this.#unseen.has(file.id)];
    for (const clause of (query.get("q") ?? "").split(" and ")) {
      const parent = /^'((?:[^'\\]|\\.)+)' in parents$/.exec(clause);
      const mimeType = /^mimeType = '([^']+)'$/.exec(clause);
      if (parent) {
        const id = parent[1] === "root" ? this.#rootFolderId : (parent[1] ?? "");
        filters.push((file) => file.parents?.includes(id) ?? false);
      } else if (mimeType) {
        filters.push((file) => file.mimeType === mimeType[1]);
      } else if (clause === "trashed = false") {
        filters.push((file) => !file.trashed);
      } else if (clause === "sharedWithMe = true") {
        filters.push((file) => file.sharedWithMeTime !== undefined);
      } else {
        fail(response, `FakeDrive: unscripted query clause ${clause}`);
        return;
      }
    }
    const allDrives = query.get("includeItemsFromAllDrives") === "true" && query.get("supportsAllDrives") === "true";
    // The corpus the list searches: by default `user`, the files "owned by or shared to the user", those shared with
    // it directly from a shared drive only with the items of all drives included; `drive`, one shared drive the
    // account is a member of, named by `driveId`; `allDrives`, everything.
    const corpora = query.get("corpora") ?? "user";
    const driveId = query.get("driveId");
    let inCorpus: (file: RecordedFile) => boolean;
    if (corpora === "user") {
      inCorpus = (file) => file.driveId === undefined || (allDrives && file.sharedWithMeTime !== undefined);
    } else if (corpora === "allDrives") inCorpus = (file) => allDrives || file.driveId === undefined;
    else if (corpora === "drive" && driveId !== null && allDrives) {
      const refused = this.#membershipRefused.get(driveId);
      if (
        !this.#drives.some((each) => each.id === driveId) ||
        refused === "first_page" ||
        (refused === "next_pages" && query.has("pageToken"))
      ) {
        error(response, "team_drive_membership_required");
        return;
      }
      inCorpus = (file) => file.driveId === driveId;
    } else {
      fail(response, `FakeDrive: unscripted corpora ${corpora} (driveId ${driveId})`);
      return;
    }
    const incomplete = this.#incompleteIn.has(corpora);
    // As Google: an incomplete search may leave any file out; this one leaves out every file.
    const files = incomplete
      ? []
      : this.#files.filter((file) => inCorpus(file) && filters.every((filter) => filter(file)));
    // Google gives only the fields the call asks for: without `incompleteSearch` in them, nothing says it is incomplete.
    const asked = (query.get("fields") ?? "").split(",").includes("incompleteSearch");
    send(response, 200, {
      kind: "drive#fileList",
      ...(asked ? { incompleteSearch: incomplete } : {}),
      ...this.#page(files, query, "files"),
    });
  }

  #export(response: ServerResponse, id: string, query: URLSearchParams): void {
    const found = this.#visible(id, query);
    if (!found) {
      error(response, "not_found");
      return;
    }
    const tooLarge = this.#tooLargeToExport.get(id);
    if (tooLarge !== undefined) {
      error(response, tooLarge);
      return;
    }
    const text = this.#exports[id]?.[query.get("mimeType") ?? ""];
    if (text === undefined) {
      fail(response, `FakeDrive: no export of ${id} as ${query.get("mimeType")}`);
      return;
    }
    response.writeHead(200, { "content-type": `${query.get("mimeType")}; charset=utf-8` }).end(text);
  }

  /** `spreadsheets.values.get` of the rows `from` to `to` of one tab, A1 notation: `'Tab name'!1:50002`. */
  #values(response: ServerResponse, id: string, range: string): void {
    const found = this.#spreadsheets[id];
    if (!found) {
      error(response, "not_found");
      return;
    }
    const parsed = /^'((?:[^']|'')+)'!(\d+):(\d+)$/.exec(range);
    if (!parsed) {
      fail(response, `FakeDrive: unscripted range ${range}`);
      return;
    }
    const title = (parsed[1] ?? "").replaceAll("''", "'");
    const rows = found.values[title];
    if (rows === undefined) {
      fail(response, `FakeDrive: no tab ${title}`);
      return;
    }
    const selected = rows.slice(Number(parsed[2]) - 1, Number(parsed[3]));
    // As the Sheets API: an empty range has no `values` at all.
    send(response, 200, { range, majorDimension: "ROWS", ...(selected.length === 0 ? {} : { values: selected }) });
  }

  /** A page of a list, as Google gives it: the page token is the index of the next item. */
  #page<T>(items: T[], query: URLSearchParams, field: string): Json {
    const start = Number(query.get("pageToken") ?? "0");
    const size = Math.min(Number(query.get("pageSize") ?? "100"), this.#pageSize);
    const end = start + size;
    return { [field]: items.slice(start, end), ...(end < items.length ? { nextPageToken: String(end) } : {}) };
  }
}

function send(response: ServerResponse, status: number, body: Json, headers: Record<string, string> = {}): void {
  response
    .writeHead(status, { "content-type": "application/json; charset=UTF-8", ...headers })
    .end(JSON.stringify(body));
}

function error(response: ServerResponse, name: string, headers: Record<string, string> = {}): void {
  const body = ERRORS[name];
  if (!body) throw new Error(`FakeDrive: no recorded error ${name}`);
  send(response, body.error.code, body, headers);
}

function fail(response: ServerResponse, message: string): void {
  send(response, 500, { error: { code: 500, message, errors: [{ message, domain: "global", reason: "fake" }] } });
}
