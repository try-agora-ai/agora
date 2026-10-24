import { ConnectorsContract, fromPublicId, toPublicId } from "@agora/contracts";
import { err, ok } from "../../platform/result.ts";
import type { LibraryFile, LibrarySources, SourceRootList, SourceSync } from "../../ports/library-sources.ts";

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

/** The Connectors could not be asked: the connection failed (fetch's `TypeError`) or the deadline passed. */
function unreachable(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError"))
  );
}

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
    createdAt: new Date(file.created_at),
  };
}

export function createConnectorsLibrarySources(options: { url: string; token: string } | undefined): LibrarySources {
  const base = options?.url.replace(/\/+$/, "");

  /** The Connectors' answer: the parsed body when it succeeded, or the status and the code of their problem. */
  async function send<T>(path: string, init: RequestInit, schema: { parse(value: unknown): T }) {
    // The API starts without the Connectors, so the rest of it works where they are not up yet (#256).
    if (!options) {
      throw new ConnectorsError("The Connectors are not configured: set CONNECTORS_URL and CONNECTORS_API_TOKEN");
    }
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: { ...(typeof init.body === "string" ? jsonHeaders : {}), authorization: `Bearer ${options.token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json: unknown = await response.json().catch(() => null);
    if (response.ok) return { ok: true as const, value: schema.parse(json) };
    const code = typeof json === "object" && json !== null && "code" in json ? String(json.code) : "unknown";
    return { ok: false as const, status: response.status, code };
  }

  async function call<T>(path: string, init: RequestInit, schema: { parse(value: unknown): T }): Promise<T> {
    const answer = await send(path, init, schema);
    if (answer.ok) return answer.value;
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
      };
      const form = new FormData();
      form.set("metadata", JSON.stringify(metadata));
      // The name travels in the metadata; the part's own file name says nothing.
      form.set("file", new Blob([input.content]), "file");
      return toLibraryFile(await call("/v1/files", { method: "POST", body: form }, ConnectorsContract.StoredFile));
    },

    async listFiles(workspaceId, connectionId) {
      const query = new URLSearchParams({
        workspace_id: toPublicId("workspace", workspaceId),
        connection_id: toPublicId("connection", connectionId),
      });
      const answer = await call(`/v1/files?${query}`, { method: "GET" }, ConnectorsContract.FileListResponse);
      return answer.files.map(toLibraryFile);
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
  };
}
