import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import type {
  LibraryFile,
  LibraryFileStatus,
  LibrarySources,
  ReconnectReason,
  SourceChild,
  SourceDocument,
  SourceRoot,
  SourceStorage,
  SourceSync,
} from "../../ports/library-sources.ts";
import { ServiceUnavailableError } from "../../ports/service-unavailable.ts";
import type { FakeLibraryIndex } from "./library-index.ts";

type StoreFileInput = Parameters<LibrarySources["storeFile"]>[0];
type StoredFile = LibraryFile & { workspaceId: string; connectionId: string; dataSourceId: string };
type ConnectorInput = Parameters<LibrarySources["ensureConnector"]>[0];
type Root = Omit<SourceRoot, "selected">;

/** #318: when the fake Connectors read every Connection's roots. */
export const ROOTS_READ_AT = new Date("2026-10-23T09:00:00.000Z");

/**
 * The Connectors faked in memory: what reached them is in `received`, and a file's trip to the Core ends when the
 * test says so, with `finish`. A file belongs to one workspace and Connection, as in the Connectors.
 */
export class FakeLibrarySources implements LibrarySources {
  readonly received: StoreFileInput[] = [];
  /** The connectors created, once each (#251). */
  readonly connectors: ConnectorInput[] = [];
  private readonly files: StoredFile[] = [];
  private readonly roots = new Map<string, Root[]>();
  /** #318: the Connections whose roots an Owner asked to read again, in order. */
  readonly refreshes: string[] = [];
  private readonly syncs = new Map<string, SourceSync>();
  private unavailable = false;
  /** The Connections whose reconnection reached the Connectors (#255), in order. */
  readonly reconnections: Array<{ workspaceId: string; connectionId: string; accountChanged: boolean }> = [];
  private readonly needingReconnection = new Map<string, { reason: ReconnectReason; since: Date | null }>();
  /** #317: the syncs the Connectors delayed, by Connection. */
  private readonly delays = new Map<string, { delayedCode: string; delayedSince: Date }>();
  private readonly children = new Map<string, SourceChild[]>();
  /** #298: the cut and skipped documents of each Connection, each with the cursor that pages after it. */
  private readonly documents = new Map<string, Array<SourceDocument & { cursor: string }>>();
  private connectorsDown = false;
  /** #1319: the attachments of the Rooms' messages, kept apart from the Library's files: their bytes by workspace. */
  private readonly attachmentBytes = new Map<string, number[]>();
  private storageDown = false;
  /** #316: the Connections whose removal reached the Connectors, once each. */
  readonly removedConnections: Array<Parameters<LibrarySources["removeConnection"]>[0]> = [];
  private readonly removedFiles = new Set<string>();
  private removalsDown = false;
  /** #316: the faked Core behind the Connectors, which a removal takes the content out of, as they do. */
  private readonly index: FakeLibraryIndex | undefined;

  constructor(index?: FakeLibraryIndex) {
    this.index = index;
  }

  async storeFile(input: StoreFileInput): Promise<LibraryFile> {
    this.received.push(input);
    const now = new Date();
    const file: StoredFile = {
      id: uuidv7(now),
      name: input.name,
      kind: input.kind,
      sizeBytes: input.content.byteLength,
      status: "queued",
      textBytes: null,
      failureCode: null,
      uploadedBy: input.uploadedBy,
      createdAt: now,
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      dataSourceId: input.dataSourceId,
    };
    this.files.push(file);
    return this.toFile(file);
  }

  async listFiles(workspaceId: string, connectionId: string, fileIds?: string[]): Promise<LibraryFile[]> {
    return this.files
      .filter((file) => file.workspaceId === workspaceId && file.connectionId === connectionId)
      .filter((file) => fileIds === undefined || fileIds.includes(file.id))
      .filter((file) => !this.removedFiles.has(file.id))
      .reverse()
      .map((file) => this.toFile(file));
  }

  /** #1319: an attachment of a message, for the storage sums; its content does not matter here. */
  addAttachment(workspaceId: string, sizeBytes: number): void {
    this.attachmentBytes.set(workspaceId, [...(this.attachmentBytes.get(workspaceId) ?? []), sizeBytes]);
  }

  /** #1319: from now on `storageUsage` rejects as Connectors that are down; `true` brings them back. */
  setStorageAnswering(answering: boolean): void {
    this.storageDown = !answering;
  }

  async storageUsage(workspaceId: string, fileIds: string[]): Promise<SourceStorage> {
    if (this.storageDown) throw new ServiceUnavailableError("connectors", "The Connectors did not answer");
    const bySource = new Map<string, { files: number; fileBytes: number }>();
    for (const file of this.files) {
      if (file.workspaceId !== workspaceId || this.removedFiles.has(file.id)) continue;
      const sum = bySource.get(file.dataSourceId) ?? { files: 0, fileBytes: 0 };
      bySource.set(file.dataSourceId, { files: sum.files + 1, fileBytes: sum.fileBytes + file.sizeBytes });
    }
    const attachments = this.attachmentBytes.get(workspaceId) ?? [];
    return {
      dataSources: [...bySource]
        .map(([dataSourceId, sum]) => ({ dataSourceId, ...sum }))
        .sort((a, b) => a.dataSourceId.localeCompare(b.dataSourceId)),
      attachments: { files: attachments.length, bytes: attachments.reduce((sum, bytes) => sum + bytes, 0) },
      files: this.files
        .filter(
          (file) => file.workspaceId === workspaceId && fileIds.includes(file.id) && !this.removedFiles.has(file.id),
        )
        .map((file) => ({ fileId: file.id, sizeBytes: file.sizeBytes })),
    };
  }

  async isFileListed(workspaceId: string, connectionId: string, fileId: string) {
    return ok((await this.listFiles(workspaceId, connectionId, [fileId])).length > 0);
  }

  /** An address that names the workspace and the file, for a test to tell which file it opens. */
  async fileUrl(workspaceId: string, fileId: string): Promise<string | undefined> {
    const file = this.files.find((candidate) => candidate.id === fileId && candidate.workspaceId === workspaceId);
    return file && `https://files.test/${workspaceId}/${fileId}`;
  }

  /** Ends the file's trip to the Core, as the upsert queue would. */
  finish(fileId: string, outcome: { status: Exclude<LibraryFileStatus, "queued">; textBytes?: number }): void {
    const file = this.files.find((candidate) => candidate.id === fileId);
    if (!file) throw new Error(`FakeLibrarySources: no file ${fileId}`);
    file.status = outcome.status;
    file.textBytes = outcome.textBytes ?? null;
    file.failureCode = outcome.status === "failed" ? "core_refused" : null;
  }

  private toFile({ workspaceId: _w, connectionId: _c, dataSourceId: _d, ...file }: StoredFile): LibraryFile {
    return { ...file };
  }

  /** The roots the integration of the Connection sees, from now on. */
  willListRoots(connectionId: string, roots: Root[]): void {
    this.roots.set(connectionId, roots);
  }

  /** The source stops answering, as Notion down or refusing the credential. */
  sourceDown(): void {
    this.unavailable = true;
  }

  /**
   * The Connectors found the Connection's credential no longer works, for `reason`, and paused its cycles, `since` then
   * (#298), or since a time they did not keep.
   */
  needReconnecting(connectionId: string, reason: ReconnectReason, since: Date | null = null): void {
    this.needingReconnection.set(connectionId, { reason, since });
  }

  /** #317: the Connectors delayed the Connection's sync, for `code`, since `since`. */
  delaySync(connectionId: string, code: string, since: Date): void {
    this.delays.set(connectionId, { delayedCode: code, delayedSince: since });
  }

  /** #298: what the source shows under the node `nodeId` of the Connection, from now on. */
  willListChildren(connectionId: string, nodeId: string, children: SourceChild[]): void {
    this.children.set(`${connectionId}/${nodeId}`, children);
  }

  /** #298: the documents the Connection's sync cut or skipped, in the order the Connectors page them. */
  willListDocuments(connectionId: string, documents: SourceDocument[]): void {
    this.documents.set(
      connectionId,
      documents.map((document) => ({ ...document, cursor: uuidv7(new Date()) })),
    );
  }

  async listChildren(workspaceId: string, connectionId: string, node: { id: string; kind: SourceRoot["kind"] }) {
    this.connectorOf(workspaceId, connectionId);
    if (this.unavailable) return err({ code: "source_unavailable" as const });
    const children = this.children.get(`${connectionId}/${node.id}`);
    return children === undefined ? err({ code: "node_not_found" as const }) : ok(children);
  }

  async listDocuments(
    workspaceId: string,
    connectionId: string,
    page: { list: "cut" | "skipped"; after?: string | undefined; limit: number },
  ) {
    const known = this.connectors.some(
      (each) => each.workspaceId === workspaceId && each.connectionId === connectionId,
    );
    if (!known) return undefined;
    const listed = (this.documents.get(connectionId) ?? []).filter((document) =>
      page.list === "cut" ? document.reason === "cut" : document.reason !== "cut",
    );
    const start = page.after === undefined ? 0 : listed.findIndex((document) => document.cursor === page.after) + 1;
    const shown = listed.slice(start, start + page.limit);
    return {
      documents: shown.map(({ cursor: _, ...document }) => document),
      nextCursor: start + page.limit < listed.length ? (shown.at(-1)?.cursor ?? null) : null,
    };
  }

  /** #316: the Connectors stop answering the removals, as when they, or the Core behind them, are down. */
  failRemovals(): void {
    this.removalsDown = true;
  }

  /** #316: the Connectors answer the removals again. */
  answerRemovals(): void {
    this.removalsDown = false;
  }

  async removeConnection(input: Parameters<LibrarySources["removeConnection"]>[0]) {
    if (this.removalsDown) return err({ code: "source_unavailable" as const });
    const known = this.removedConnections.some(
      (each) => each.workspaceId === input.workspaceId && each.connectionId === input.connectionId,
    );
    if (!known) this.removedConnections.push(input);
    this.index?.removeDataSource(input.dataSourceId);
    for (const file of this.files) {
      if (file.workspaceId === input.workspaceId && file.connectionId === input.connectionId) {
        this.removedFiles.add(file.id);
      }
    }
    return ok(undefined);
  }

  async removeFile(workspaceId: string, fileId: string) {
    if (this.removalsDown) return err({ code: "source_unavailable" as const });
    const file = this.files.find((candidate) => candidate.id === fileId && candidate.workspaceId === workspaceId);
    if (!file) return err({ code: "file_not_found" as const });
    this.removedFiles.add(file.id);
    // The file's document in the Core carries its public id (ADR-0046).
    if (this.index?.has(file.dataSourceId)) this.index.removeDocument(file.dataSourceId, `file_${file.id}`);
    return ok(undefined);
  }

  /** The Connectors stop answering the reconnection, as when they are down. */
  failReconnections(): void {
    this.connectorsDown = true;
  }

  async reconnected(
    workspaceId: string,
    connectionId: string,
    accountChanged: boolean,
  ): ReturnType<LibrarySources["reconnected"]> {
    if (this.connectorsDown) return err({ code: "source_unavailable" as const });
    this.reconnections.push({ workspaceId, connectionId, accountChanged });
    const known = this.connectors.some(
      (each) => each.workspaceId === workspaceId && each.connectionId === connectionId,
    );
    if (known) this.needingReconnection.delete(connectionId);
    return ok(undefined);
  }

  /** How the Connection stands for the Connectors: needing reconnecting, or authorized. */
  private stateOf(
    connectionId: string,
  ): Pick<SourceSync, "connectionState" | "reconnectReason" | "needsReconnectingSince"> {
    const needing = this.needingReconnection.get(connectionId);
    return needing === undefined
      ? { connectionState: "authorized", reconnectReason: null, needsReconnectingSince: null }
      : {
          connectionState: "needs_reconnecting",
          reconnectReason: needing.reason,
          needsReconnectingSince: needing.since,
        };
  }

  async ensureConnector(input: ConnectorInput): Promise<void> {
    const known = this.connectors.some(
      (each) => each.workspaceId === input.workspaceId && each.connectionId === input.connectionId,
    );
    if (!known) this.connectors.push(input);
  }

  async listRoots(workspaceId: string, connectionId: string) {
    const connector = this.connectorOf(workspaceId, connectionId);
    if (this.unavailable) return err({ code: "source_unavailable" as const });
    const selection = this.syncs.get(connector.connectionId)?.selection ?? [];
    return ok({
      roots: (this.roots.get(connectionId) ?? []).map((root) => ({ ...root, selected: selection.includes(root.id) })),
      readAt: ROOTS_READ_AT,
      reading: this.refreshes.includes(connectionId),
    });
  }

  /** #318: the read asked for stays under way: the roots answer as they were. */
  async refreshRoots(workspaceId: string, connectionId: string) {
    this.connectorOf(workspaceId, connectionId);
    if (this.unavailable) return err({ code: "source_unavailable" as const });
    this.refreshes.push(connectionId);
    return this.listRoots(workspaceId, connectionId);
  }

  async selectRoots(workspaceId: string, connectionId: string, rootIds: string[]) {
    this.connectorOf(workspaceId, connectionId);
    if (this.unavailable) return err({ code: "source_unavailable" as const });
    const known = new Set((this.roots.get(connectionId) ?? []).map((root) => root.id));
    if (rootIds.some((id) => !known.has(id))) return err({ code: "root_not_found" as const });
    const sync: SourceSync = {
      ...this.stateOf(connectionId),
      status: "syncing",
      selection: rootIds,
      documents: 0,
      truncated: 0,
      failed: 0,
      skipped: { unsupportedType: 0, tooLarge: 0 },
      startedAt: new Date("2026-01-01T00:00:00.000Z"),
      finishedAt: null,
      errorCode: null,
      delayedCode: null,
      delayedSince: null,
    };
    this.syncs.set(connectionId, sync);
    return ok(sync);
  }

  async readSync(workspaceId: string, connectionId: string): Promise<SourceSync | undefined> {
    const connector = this.connectors.find(
      (each) => each.workspaceId === workspaceId && each.connectionId === connectionId,
    );
    if (!connector) return undefined;
    const known = this.syncs.get(connectionId);
    if (known) return { ...known, ...this.stateOf(connectionId), ...this.delays.get(connectionId) };
    return {
      ...this.stateOf(connectionId),
      status: "not_started",
      selection: [],
      documents: 0,
      truncated: 0,
      failed: 0,
      skipped: { unsupportedType: 0, tooLarge: 0 },
      startedAt: null,
      finishedAt: null,
      errorCode: null,
      delayedCode: null,
      delayedSince: null,
    };
  }

  /** A connector of the workspace: the Connectors answer 404 for one of another workspace, and so does this. */
  private connectorOf(workspaceId: string, connectionId: string): ConnectorInput {
    const connector = this.connectors.find(
      (each) => each.workspaceId === workspaceId && each.connectionId === connectionId,
    );
    if (!connector) throw new Error(`FakeLibrarySources: no connector ${connectionId} in the workspace`);
    return connector;
  }
}
