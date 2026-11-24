import { ConnectorsContract, fromPublicId, toPublicId } from "@agora/contracts";
import { err, ok } from "../../platform/result.ts";
import type { LibraryFile, LibrarySources, SourceRootList, SourceSync } from "../../ports/library-sources.ts";
import type { AttachmentContent, MessageAttachment, MessageAttachments } from "../../ports/message-attachments.ts";
import { ServiceUnavailableError } from "../../ports/service-unavailable.ts";

// #246, #251: the Library's sources through the Connectors' internal HTTP API (ADR-0044), with their contract from
// @agora/contracts. Only this file knows their paths and their prefixed ids.

// A file of 50 MB on a slow network still goes in this time; a list longer than it is reported as a failure.
const TIMEOUT_MS = 120_000;

/** Why the Connectors did not answer: the status and the code of their problem, never the file's name or text. */
class ConnectorsError extends Error {
  override name = "ConnectorsError";
}

type StoredFile = ReturnType<typeof ConnectorsContract.StoredFile.parse>;
type FileMetadata = ReturnType<typeof ConnectorsContract.FileMetadata.parse>;
type ConnectorRequest = ReturnType<typeof ConnectorsContract.ConnectorRequest.parse>;
type RootListResponse = ReturnType<typeof ConnectorsContract.RootListResponse.parse>;
type RootsRefreshRequest = ReturnType<typeof ConnectorsContract.RootsRefreshRequest.parse>;
type SelectionRequest = ReturnType<typeof ConnectorsContract.SelectionRequest.parse>;
type SyncResponse = ReturnType<typeof ConnectorsContract.SyncResponse.parse>;
type ReconnectedRequest = ReturnType<typeof ConnectorsContract.ReconnectedRequest.parse>;
type ConnectionRemovalRequest = ReturnType<typeof ConnectorsContract.ConnectionRemovalRequest.parse>;
type FileRemovalRequest = ReturnType<typeof ConnectorsContract.FileRemovalRequest.parse>;
type StoredAttachment = ReturnType<typeof ConnectorsContract.StoredAttachment.parse>;
type AttachmentMetadata = ReturnType<typeof ConnectorsContract.AttachmentMetadata.parse>;

/**
 * The Connectors could not be asked: not configured, the connection failed (fetch's `TypeError`) or the deadline passed.
 * #652: `send` reports all of them as the Connectors unavailable.
 */
function unreachable(error: unknown): boolean {
  return (
    error instanceof ServiceUnavailableError ||
    error instanceof TypeError ||
    (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError"))
  );
}

/** The answers of Connectors, or of what stands in front of them, that are down rather than refusing (#652). */
const DOWN = [502, 503, 504];

const jsonHeaders = { "content-type": "application/json" };

const toSourceSync = (sync: SyncResponse): SourceSync => ({
  connectionState: sync.connection_state,
  reconnectReason: sync.reconnect_reason,
  status: sync.status,
  selection: sync.selection,
  documents: sync.documents,
  truncated: sync.truncated,
  failed: sync.failed,
  skipped: { unsupportedType: sync.skipped.unsupported_type, tooLarge: sync.skipped.too_large },
  startedAt: sync.started_at === null ? null : new Date(sync.started_at),
  finishedAt: sync.finished_at === null ? null : new Date(sync.finished_at),
  errorCode: sync.error_code,
  needsReconnectingSince: sync.needs_reconnecting_since === null ? null : new Date(sync.needs_reconnecting_since),
  delayedCode: sync.delayed_code,
  delayedSince: sync.delayed_since === null ? null : new Date(sync.delayed_since),
});

/** The roots the Connectors answered, in the domain's form, or the source unavailable they told. */
function toRootList(
  answer: { ok: true; value: RootListResponse } | { ok: false; status: number; code: string },
): { ok: true; value: SourceRootList } | { ok: false; error: { code: "source_unavailable" } } {
  if (!answer.ok) {
    if (answer.code === "source_unavailable") return err({ code: "source_unavailable" as const });
    throw new ConnectorsError(`The Connectors answered ${answer.status} ${answer.code}`);
  }
  return ok({
    roots: answer.value.roots.map((root) => ({
      id: root.node_id,
      kind: root.kind,
      title: root.title,
      selected: root.selected,
    })),
    readAt: answer.value.read_at === null ? null : new Date(answer.value.read_at),
    reading: answer.value.reading,
  });
}

function toLibraryFile(file: StoredFile): LibraryFile {
  const id = fromPublicId("file", file.file_id);
  // The contract's schema checked the prefix already; a mismatch is a broken service.
  if (id === undefined) throw new ConnectorsError("The Connectors answered an id that is not a file");
  return {
    id,
    name: file.name,
    kind: file.kind,
    sizeBytes: file.size_bytes,
    status: file.status,
    textBytes: file.text_bytes,
    failureCode: file.failure_code,
    uploadedBy: file.uploaded_by === null ? null : (fromPublicId("user", file.uploaded_by) ?? null),
    createdAt: new Date(file.created_at),
  };
}

/** #709: an attachment as the Connectors answered it, in the domain's ids. */
function toAttachment(stored: StoredAttachment): MessageAttachment {
  // The contract's schema checked the prefixes already.
  return {
    id: stored.file_id.slice("file_".length),
    name: stored.name,
    kind: stored.kind,
    sizeBytes: stored.size_bytes,
    uploadedBy: stored.uploaded_by.slice("user_".length),
  };
}

/**
 * The Library's sources, and #709 the attachments of the Rooms' messages: both kept by the Connectors, through the same
 * client.
 */
export function createConnectorsLibrarySources(
  options: { url: string; token: string } | undefined,
): LibrarySources & MessageAttachments {
  const base = options?.url.replace(/\/+$/, "");

  /** The Connectors' answer: the parsed body when it succeeded, or the status and the code of their problem. */
  async function send<T>(path: string, init: RequestInit, schema: { parse(value: unknown): T }) {
    // The API starts without the Connectors, so the rest of it works where they are not up yet (#256).
    if (!options) {
      throw new ServiceUnavailableError(
        "connectors",
        "The Connectors are not configured: set CONNECTORS_URL and CONNECTORS_API_TOKEN",
      );
    }
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        ...init,
        headers: { ...(typeof init.body === "string" ? jsonHeaders : {}), authorization: `Bearer ${options.token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      if (!unreachable(error)) throw error;
      throw new ServiceUnavailableError("connectors", "The Connectors did not answer");
    }
    const json: unknown = await response.json().catch(() => null);
    if (response.ok) return { ok: true as const, value: schema.parse(json) };
    const code = typeof json === "object" && json !== null && "code" in json ? String(json.code) : "unknown";
    return { ok: false as const, status: response.status, code };
  }

  async function call<T>(path: string, init: RequestInit, schema: { parse(value: unknown): T }): Promise<T> {
    const answer = await send(path, init, schema);
    if (answer.ok) return answer.value;
    if (DOWN.includes(answer.status)) {
      throw new ServiceUnavailableError("connectors", `The Connectors answered ${answer.status}`);
    }
    throw new ConnectorsError(`The Connectors answered ${answer.status} ${answer.code}`);
  }

  const connectorQuery = (workspaceId: string, connectionId: string) =>
    new URLSearchParams({
      workspace_id: toPublicId("workspace", workspaceId),
      connection_id: toPublicId("connection", connectionId),
    });

  return {
    async storeFile(input) {
      const metadata: FileMetadata = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        connection_id: toPublicId("connection", input.connectionId),
        data_source_id: toPublicId("dataSource", input.dataSourceId),
        name: input.name,
        kind: input.kind,
        uploaded_by: toPublicId("user", input.uploadedBy),
      };
      const form = new FormData();
      form.set("metadata", JSON.stringify(metadata));
      // The name travels in the metadata; the part's own file name says nothing.
      form.set("file", new Blob([input.content]), "file");
      return toLibraryFile(await call("/v1/files", { method: "POST", body: form }, ConnectorsContract.StoredFile));
    },

    async listFiles(workspaceId, connectionId, fileIds) {
      const query = connectorQuery(workspaceId, connectionId);
      if (fileIds !== undefined) query.set("file_ids", fileIds.map((id) => toPublicId("file", id)).join(","));
      const answer = await call(`/v1/files?${query}`, { method: "GET" }, ConnectorsContract.FileListResponse);
      return answer.files.map(toLibraryFile);
    },

    async storageUsage(workspaceId, fileIds) {
      const body = JSON.stringify({
        workspace_id: toPublicId("workspace", workspaceId),
        file_ids: fileIds.map((id) => toPublicId("file", id)),
      });
      const answer = await call("/v1/storage", { method: "POST", body }, ConnectorsContract.StorageUsageResponse);
      // The contract's schema checked each prefix: what follows it is the bare id (ADR-0013).
      return {
        dataSources: answer.data_sources.map((source) => ({
          dataSourceId: source.data_source_id.slice("datasource_".length),
          files: source.files,
          fileBytes: source.file_bytes,
        })),
        attachments: answer.attachments,
        files: answer.files.map((file) => ({ fileId: file.file_id.slice("file_".length), sizeBytes: file.size_bytes })),
      };
    },

    // #316: asked by a removal, which answers source_unavailable rather than a 500 when the Connectors are down.
    async isFileListed(workspaceId, connectionId, fileId) {
      const query = connectorQuery(workspaceId, connectionId);
      query.set("file_ids", toPublicId("file", fileId));
      try {
        const answer = await send(`/v1/files?${query}`, { method: "GET" }, ConnectorsContract.FileListResponse);
        if (answer.ok) return ok(answer.value.files.length > 0);
        if (answer.status === 503) return err({ code: "source_unavailable" as const });
        throw new ConnectorsError(`The Connectors answered ${answer.status} ${answer.code}`);
      } catch (error) {
        if (!unreachable(error)) throw error;
        return err({ code: "source_unavailable" as const });
      }
    },

    async fileUrl(workspaceId, fileId) {
      const query = new URLSearchParams({ workspace_id: toPublicId("workspace", workspaceId) });
      const path = `/v1/files/${toPublicId("file", fileId)}/url?${query}`;
      const answer = await send(path, { method: "GET" }, ConnectorsContract.FileUrlResponse);
      if (answer.ok) return answer.value.url;
      // No such file in the workspace.
      if (answer.status === 404) return undefined;
      throw new ConnectorsError(`The Connectors answered ${answer.status} ${answer.code}`);
    },

    async storeAttachment(input) {
      const metadata: AttachmentMetadata = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        room_id: toPublicId("room", input.roomId),
        name: input.name,
        kind: input.kind,
        uploaded_by: toPublicId("user", input.uploadedBy),
      };
      const form = new FormData();
      form.set("metadata", JSON.stringify(metadata));
      // The name travels in the metadata; the part's own file name says nothing.
      form.set("file", new Blob([input.content]), "file");
      return toAttachment(
        await call("/v1/attachments", { method: "POST", body: form }, ConnectorsContract.StoredAttachment),
      );
    },

    async findAttachments(workspaceId, roomId, ids) {
      if (ids.length === 0) return [];
      const query = new URLSearchParams({
        workspace_id: toPublicId("workspace", workspaceId),
        room_id: toPublicId("room", roomId),
        file_ids: ids.map((id) => toPublicId("file", id)).join(","),
      });
      const answer = await call(`/v1/attachments?${query}`, {}, ConnectorsContract.AttachmentListResponse);
      return answer.attachments.map(toAttachment);
    },

    async attachmentUrl(workspaceId, roomId, id) {
      const query = new URLSearchParams({
        workspace_id: toPublicId("workspace", workspaceId),
        room_id: toPublicId("room", roomId),
      });
      const answer = await send(
        `/v1/attachments/${toPublicId("file", id)}/url?${query}`,
        {},
        ConnectorsContract.FileUrlResponse,
      );
      if (answer.ok) return answer.value.url;
      // No such attachment in the Room.
      if (answer.status === 404) return undefined;
      throw new ConnectorsError(`The Connectors answered ${answer.status} ${answer.code}`);
    },

    // #709 (c2b): asked by a run; the Connectors or the Core down is a file the run cannot read now, not a failed run.
    async attachmentContent(workspaceId, roomId, id): Promise<AttachmentContent | undefined> {
      const query = new URLSearchParams({
        workspace_id: toPublicId("workspace", workspaceId),
        room_id: toPublicId("room", roomId),
      });
      const path = `/v1/attachments/${toPublicId("file", id)}/content?${query}`;
      try {
        const answer = await send(path, {}, ConnectorsContract.AttachmentContentResponse);
        if (answer.ok) {
          const content = answer.value;
          return content.kind === "image"
            ? { kind: "image", mediaType: content.media_type, data: content.data }
            : content;
        }
        // No such attachment in the Room.
        if (answer.status === 404) return undefined;
        // #652: the Connectors, or what stands in front of them, down.
        if (!DOWN.includes(answer.status)) {
          throw new ConnectorsError(`The Connectors answered ${answer.status} ${answer.code}`);
        }
      } catch (error) {
        if (!unreachable(error)) throw error;
      }
      return { kind: "unreadable", reason: "unavailable" };
    },

    async ensureConnector(input) {
      const body: ConnectorRequest = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        connection_id: toPublicId("connection", input.connectionId),
        provider: input.provider,
        data_source_id: toPublicId("dataSource", input.dataSourceId),
        credential_id: toPublicId("credential", input.credentialId),
      };
      await call("/v1/connectors", { method: "PUT", body: JSON.stringify(body) }, { parse: () => undefined });
    },

    async listRoots(workspaceId, connectionId) {
      const query = connectorQuery(workspaceId, connectionId);
      const answer = await send(
        `/v1/connectors/roots?${query}`,
        { method: "GET" },
        ConnectorsContract.RootListResponse,
      );
      return toRootList(answer);
    },

    async refreshRoots(workspaceId, connectionId) {
      const body: RootsRefreshRequest = {
        workspace_id: toPublicId("workspace", workspaceId),
        connection_id: toPublicId("connection", connectionId),
      };
      const init = { method: "POST", body: JSON.stringify(body) };
      return toRootList(await send("/v1/connectors/roots/refresh", init, ConnectorsContract.RootListResponse));
    },

    async selectRoots(workspaceId, connectionId, rootIds) {
      const body: SelectionRequest = {
        workspace_id: toPublicId("workspace", workspaceId),
        connection_id: toPublicId("connection", connectionId),
        root_ids: rootIds,
      };
      const init = { method: "PUT", body: JSON.stringify(body) };
      const answer = await send("/v1/connectors/selection", init, ConnectorsContract.SyncResponse);
      if (!answer.ok) {
        if (answer.code === "source_unavailable") return err({ code: "source_unavailable" as const });
        if (answer.code === "root_not_found") return err({ code: "root_not_found" as const });
        throw new ConnectorsError(`The Connectors answered ${answer.status} ${answer.code}`);
      }
      return ok(toSourceSync(answer.value));
    },

    async listChildren(workspaceId, connectionId, node) {
      const query = connectorQuery(workspaceId, connectionId);
      query.set("node_id", node.id);
      query.set("kind", node.kind);
      const answer = await send(
        `/v1/connectors/children?${query}`,
        { method: "GET" },
        ConnectorsContract.ChildListResponse,
      );
      if (!answer.ok) {
        if (answer.code === "source_unavailable") return err({ code: "source_unavailable" as const });
        // The account does not see the node, or the Connection has no connector to see it with.
        if (answer.status === 404) return err({ code: "node_not_found" as const });
        throw new ConnectorsError(`The Connectors answered ${answer.status} ${answer.code}`);
      }
      return ok(answer.value.children.map((child) => ({ id: child.node_id, kind: child.kind, title: child.title })));
    },

    async listDocuments(workspaceId, connectionId, page) {
      const query = connectorQuery(workspaceId, connectionId);
      query.set("list", page.list);
      query.set("limit", String(page.limit));
      if (page.after !== undefined) query.set("after", page.after);
      const answer = await send(
        `/v1/connectors/documents?${query}`,
        { method: "GET" },
        ConnectorsContract.DocumentListResponse,
      );
      // No connector yet: nothing was selected, so nothing was cut nor skipped.
      if (!answer.ok && answer.status === 404) return undefined;
      if (!answer.ok) throw new ConnectorsError(`The Connectors answered ${answer.status} ${answer.code}`);
      return {
        documents: answer.value.documents.map((document) => ({
          id: document.node_id,
          kind: document.kind,
          parentId: document.parent_id,
          name: document.name,
          reason: document.reason,
        })),
        nextCursor: answer.value.next_cursor,
      };
    },

    async readSync(workspaceId, connectionId) {
      const query = connectorQuery(workspaceId, connectionId);
      const answer = await send(`/v1/connectors/sync?${query}`, { method: "GET" }, ConnectorsContract.SyncResponse);
      if (answer.ok) return toSourceSync(answer.value);
      // No connector yet: the Connection was authorized, and nothing was selected.
      if (answer.status === 404) return undefined;
      throw new ConnectorsError(`The Connectors answered ${answer.status} ${answer.code}`);
    },

    async reconnected(workspaceId, connectionId, accountChanged) {
      const body: ReconnectedRequest = {
        workspace_id: toPublicId("workspace", workspaceId),
        connection_id: toPublicId("connection", connectionId),
        account_changed: accountChanged,
      };
      // #255: the Owner sees the reconnection fail and tries again, rather than a 500, when the Connectors are down.
      try {
        const answer = await send(
          "/v1/connectors/reconnected",
          { method: "POST", body: JSON.stringify(body) },
          { parse: () => undefined },
        );
        if (answer.ok) return ok(undefined);
        return err({ code: "source_unavailable" as const });
      } catch (error) {
        if (!unreachable(error)) throw error;
        return err({ code: "source_unavailable" as const });
      }
    },

    // #316: the Owner sees the removal fail and tries again, rather than a 500, when the Connectors or the Core are down.
    async removeConnection(input) {
      const body: ConnectionRemovalRequest = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        connection_id: toPublicId("connection", input.connectionId),
        data_source_id: toPublicId("dataSource", input.dataSourceId),
      };
      try {
        const answer = await send(
          "/v1/connections/remove",
          { method: "POST", body: JSON.stringify(body) },
          ConnectorsContract.RemovalResponse,
        );
        if (answer.ok) return ok(undefined);
        if (answer.status === 503) return err({ code: "source_unavailable" as const });
        throw new ConnectorsError(`The Connectors answered ${answer.status} ${answer.code}`);
      } catch (error) {
        if (!unreachable(error)) throw error;
        return err({ code: "source_unavailable" as const });
      }
    },

    async removeFile(workspaceId, fileId) {
      const body: FileRemovalRequest = { workspace_id: toPublicId("workspace", workspaceId) };
      try {
        const answer = await send(
          `/v1/files/${toPublicId("file", fileId)}/remove`,
          { method: "POST", body: JSON.stringify(body) },
          ConnectorsContract.RemovalResponse,
        );
        if (answer.ok) return ok(undefined);
        if (answer.status === 404) return err({ code: "file_not_found" as const });
        if (answer.status === 503) return err({ code: "source_unavailable" as const });
        throw new ConnectorsError(`The Connectors answered ${answer.status} ${answer.code}`);
      } catch (error) {
        if (!unreachable(error)) throw error;
        return err({ code: "source_unavailable" as const });
      }
    },
  };
}
