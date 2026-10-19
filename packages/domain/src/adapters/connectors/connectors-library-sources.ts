import { ConnectorsContract, fromPublicId, toPublicId } from "@agora/contracts";
import type { LibraryFile, LibrarySources } from "../../ports/library-sources.ts";

// #246: the Library's sources through the Connectors' internal HTTP API (ADR-0044), with their contract from
// @agora/contracts. Only this file knows their paths and their prefixed ids.

// A file of 50 MB on a slow network still goes in this time; a list longer than it is reported as a failure.
const TIMEOUT_MS = 120_000;

/** Why the Connectors did not answer: the status and the code of their problem, never the file's name or text. */
class ConnectorsError extends Error {
  override name = "ConnectorsError";
}

type StoredFile = ReturnType<typeof ConnectorsContract.StoredFile.parse>;
type FileMetadata = ReturnType<typeof ConnectorsContract.FileMetadata.parse>;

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

  async function call<T>(path: string, init: RequestInit, schema: { parse(value: unknown): T }): Promise<T>;
  async function call<T>(
    path: string,
    init: RequestInit,
    schema: { parse(value: unknown): T },
    absent: { notFound: true },
  ): Promise<T | undefined>;
  /** The parsed answer; with `notFound`, `undefined` for the Connectors' 404 instead of a failure. */
  async function call<T>(
    path: string,
    init: RequestInit,
    schema: { parse(value: unknown): T },
    absent: { notFound?: boolean } = {},
  ): Promise<T | undefined> {
    // The API starts without the Connectors, so the rest of it works where they are not up yet (#256).
    if (!options) {
      throw new ConnectorsError("The Connectors are not configured: set CONNECTORS_URL and CONNECTORS_API_TOKEN");
    }
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${options.token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json: unknown = await response.json().catch(() => null);
    if (response.ok) return schema.parse(json);
    if (absent.notFound === true && response.status === 404) return undefined;
    const code = typeof json === "object" && json !== null && "code" in json ? String(json.code) : "unknown";
    throw new ConnectorsError(`The Connectors answered ${response.status} ${code}`);
  }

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
      const answer = await call(path, { method: "GET" }, ConnectorsContract.FileUrlResponse, { notFound: true });
      return answer?.url;
    },
  };
}
