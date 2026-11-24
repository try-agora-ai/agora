import { createHash, timingSafeEqual } from "node:crypto";
import { ConnectorsContract, CoreContract, fromPublicId, toPublicId } from "@agora/contracts";
import { errorFields } from "@agora/domain/logger";
import { traceRequest } from "@agora/telemetry";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { routePath } from "hono/route";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";
import { readAttachmentContent } from "../attachments/attachment-content.ts";
import { type AttachmentRow, findAttachments } from "../attachments/attachments.repo.ts";
import { attachmentUrl, storeAttachment } from "../attachments/store-attachment.ts";
import type { Deps } from "../deps.ts";
import { fileUrl } from "../files/file-url.ts";
import { type FileView, listFiles } from "../files/list-files.ts";
import { storeFile } from "../files/store-file.ts";
import { removeConnection, removeFile } from "../removals/removals.ts";
import { readStorageUsage } from "../storage/storage-usage.ts";
import {
  listConnectorChildren,
  listConnectorRoots,
  type RootList,
  refreshConnectorRoots,
} from "../sync/connector-roots.ts";
import { selectConnectorRoots } from "../sync/connector-selection.ts";
import {
  ensureConnector,
  listConnectorDocuments,
  readConnectorSync,
  reconnectConnection,
  type SyncView,
} from "../sync/connectors.ts";
import { enqueueUpsert, getDocumentUpsert } from "../upserts/upserts.ts";

// The Connectors' internal HTTP (#244): only the API calls it, with its token. The bodies are in the Core's form
// (snake_case): the API hands a document the Connectors forward to the Core as it is.

/** The closed list of the codes the Connectors answer an error with (ADR-0011). */
type ProblemCode =
  | "unauthorized"
  | "invalid_request"
  | "not_found"
  | "unavailable"
  | "source_unavailable"
  | "root_not_found"
  // #709 review: an attachment's body past its limit.
  | "payload_too_large"
  | "internal";

function problem(c: Context, status: ContentfulStatusCode, code: ProblemCode, title: string) {
  return c.json({ type: "about:blank", title, status, code }, status, { "content-type": "application/problem+json" });
}

// The Core's own ceiling for a body (ADR-0042): the text arrives whole and the Core cuts it. A file sent (#246) is at
// most the API's limit, 50 MB, under it.
const MAX_BODY_BYTES = 64 * 1024 * 1024;

const toStoredFile = (file: FileView): z.infer<typeof ConnectorsContract.StoredFile> => ({
  file_id: toPublicId("file", file.id),
  name: file.name,
  kind: file.kind,
  size_bytes: file.sizeBytes,
  status: file.status,
  text_bytes: file.textBytes,
  failure_code: file.failureCode,
  created_at: file.createdAt.toISOString(),
  uploaded_by: file.uploadedBy === null ? null : toPublicId("user", file.uploadedBy),
});

/**
 * #709 review: a message's attachment is at most 10 MB, which the API checked; with room for the form's parts, and no
 * more than that even if a caller with the token sends more.
 */
const ATTACHMENT_BODY_MAX_BYTES = 10 * 1024 * 1024 + 64 * 1024;

const toStoredAttachment = (row: AttachmentRow): z.infer<typeof ConnectorsContract.StoredAttachment> => ({
  file_id: toPublicId("file", row.id),
  name: row.name,
  kind: row.kind,
  size_bytes: row.sizeBytes,
  uploaded_by: toPublicId("user", row.uploadedBy),
  created_at: row.createdAt.toISOString(),
});

const toSyncResponse = (sync: SyncView): z.infer<typeof ConnectorsContract.SyncResponse> => ({
  connection_state: sync.connectionState,
  reconnect_reason: sync.reconnectReason,
  status: sync.status,
  selection: sync.selection,
  documents: sync.documents,
  truncated: sync.truncated,
  failed: sync.failed,
  skipped: sync.skipped,
  started_at: sync.startedAt?.toISOString() ?? null,
  finished_at: sync.finishedAt?.toISOString() ?? null,
  error_code: sync.errorCode,
  needs_reconnecting_since: sync.needsReconnectingSince?.toISOString() ?? null,
  delayed_code: sync.delayedCode,
  delayed_since: sync.delayedSince?.toISOString() ?? null,
});

const toRootListResponse = (list: RootList): z.infer<typeof ConnectorsContract.RootListResponse> => ({
  roots: list.roots.map((root) => ({
    node_id: root.nodeId,
    kind: root.kind,
    title: root.title,
    selected: root.selected,
  })),
  read_at: list.readAt?.toISOString() ?? null,
  reading: list.reading,
});

/** The bare ids of a connector's query, or undefined when they are not a workspace's and a Connection's. */
function connectorKey(query: unknown) {
  const parsed = ConnectorsContract.ConnectorQuery.safeParse(query);
  if (!parsed.success) return undefined;
  const workspaceId = fromPublicId("workspace", parsed.data.workspace_id);
  const connectorId = fromPublicId("connection", parsed.data.connection_id);
  return workspaceId === undefined || connectorId === undefined ? undefined : { workspaceId, connectorId };
}

function parseJson(text: unknown): unknown {
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A connector's refusal: unknown in the workspace, a root not seen, or its source unreadable now. */
function connectorProblem(c: Context, code: "not_found" | "root_not_found" | "source_unavailable") {
  switch (code) {
    case "not_found":
      return problem(c, 404, "not_found", "Not found");
    case "root_not_found":
      return problem(c, 422, "root_not_found", "A root is not among what the integration sees");
    case "source_unavailable":
      return problem(c, 503, "source_unavailable", "The source did not answer");
  }
}

/** Compares the digests, so the time to answer says nothing of how much of the token matched. */
function sameToken(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

export function createApp(deps: Deps, options: { apiToken: string }) {
  // The authentication sits at the edge of the sub-app, so a new route cannot forget it (skill `arquitetura`).
  const internal = new Hono()
    .use(async (c, next) => {
      const header = c.req.header("authorization") ?? "";
      const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
      if (given === "" || !sameToken(given, options.apiToken)) return problem(c, 401, "unauthorized", "Unauthorized");
      await next();
    })
    .post("/upserts", bodyLimit({ maxSize: MAX_BODY_BYTES }), async (c) => {
      const body = CoreContract.UpsertDocumentRequest.safeParse(await c.req.json().catch(() => undefined));
      // ADR-0014: the body is not echoed nor logged; it may be a customer's document.
      if (!body.success) return problem(c, 400, "invalid_request", "Invalid document");
      await enqueueUpsert(deps, body.data);
      return c.json({ status: "queued" }, 202);
    })
    .get("/upserts/latest", async (c) => {
      const query = ConnectorsContract.LatestUpsertQuery.safeParse(c.req.query());
      const workspaceId = query.success ? fromPublicId("workspace", query.data.workspace_id) : undefined;
      if (!query.success || workspaceId === undefined) return problem(c, 400, "invalid_request", "Invalid query");
      const upsert = await getDocumentUpsert(deps, {
        workspaceId,
        dataSourceId: query.data.data_source_id,
        documentId: query.data.document_id,
      });
      if (!upsert) return problem(c, 404, "not_found", "Not found");
      const body: z.infer<typeof ConnectorsContract.LatestUpsertResponse> = {
        status: upsert.status,
        text_bytes: upsert.textBytes,
        attempts: upsert.attempts,
        failure_code: upsert.failureCode,
      };
      return c.json(body);
    })
    // #246: a file an Owner sent to the Library, in two parts: `metadata` (JSON) and `file`.
    .post("/files", bodyLimit({ maxSize: MAX_BODY_BYTES }), async (c) => {
      const form = await c.req.parseBody().catch(() => undefined);
      const metadata = ConnectorsContract.FileMetadata.safeParse(parseJson(form?.metadata));
      const file = form?.file;
      const workspaceId = metadata.success ? fromPublicId("workspace", metadata.data.workspace_id) : undefined;
      const connectionId = metadata.success ? fromPublicId("connection", metadata.data.connection_id) : undefined;
      const uploadedBy = metadata.success ? fromPublicId("user", metadata.data.uploaded_by) : undefined;
      // ADR-0014: neither the name nor the text is echoed or logged.
      if (
        !metadata.success ||
        workspaceId === undefined ||
        connectionId === undefined ||
        uploadedBy === undefined ||
        !(file instanceof File)
      ) {
        return problem(c, 400, "invalid_request", "Invalid file");
      }
      const stored = await storeFile(deps, {
        workspaceId,
        connectionId,
        dataSourceId: metadata.data.data_source_id,
        name: metadata.data.name,
        kind: metadata.data.kind,
        bytes: new Uint8Array(await file.arrayBuffer()),
        uploadedBy,
      });
      if (!stored.ok) {
        // #249: the Core could not read the file now; nothing was recorded, and the API's caller sends it again.
        if (stored.error.code === "core_unavailable") return problem(c, 503, "unavailable", "The Core is unavailable");
        return problem(c, 400, "invalid_request", "The file is not UTF-8 text");
      }
      return c.json(toStoredFile(stored.value), 202);
    })
    // #709: a file sent with a message of a Room, in two parts: `metadata` (JSON) and `file`. Not sent to the Core.
    .post(
      "/attachments",
      bodyLimit({
        maxSize: ATTACHMENT_BODY_MAX_BYTES,
        onError: (c) => problem(c, 413, "payload_too_large", "Attachment too large"),
      }),
      async (c) => {
        const form = await c.req.parseBody().catch(() => undefined);
        const metadata = ConnectorsContract.AttachmentMetadata.safeParse(parseJson(form?.metadata));
        const file = form?.file;
        // ADR-0014: the name is neither echoed in an error nor logged.
        if (!metadata.success || !(file instanceof File)) {
          return problem(c, 400, "invalid_request", "Invalid attachment");
        }
        // The schema checked each prefix: what follows it is the bare id (ADR-0013).
        const stored = await storeAttachment(deps, {
          workspaceId: metadata.data.workspace_id.slice("workspace_".length),
          roomId: metadata.data.room_id.slice("room_".length),
          name: metadata.data.name,
          kind: metadata.data.kind,
          bytes: new Uint8Array(await file.arrayBuffer()),
          uploadedBy: metadata.data.uploaded_by.slice("user_".length),
        });
        return c.json(toStoredAttachment(stored), 201);
      },
    )
    // #709: the attachments of a Room among the ids asked, as a message that names them is posted.
    .get("/attachments", async (c) => {
      const query = ConnectorsContract.AttachmentListQuery.safeParse(c.req.query());
      if (!query.success) return problem(c, 400, "invalid_request", "Invalid query");
      const found = await findAttachments(deps.db, {
        workspaceId: query.data.workspace_id.slice("workspace_".length),
        roomId: query.data.room_id.slice("room_".length),
        ids: query.data.file_ids.split(",").map((id) => id.slice("file_".length)),
      });
      return c.json({
        attachments: found.map(toStoredAttachment),
      } satisfies z.infer<typeof ConnectorsContract.AttachmentListResponse>);
    })
    // #709: an address that downloads an attachment for a few minutes; the API redirects to it whoever reads the Room.
    .get("/attachments/:fileId/url", async (c) => {
      const query = ConnectorsContract.AttachmentUrlQuery.safeParse(c.req.query());
      if (!query.success) return problem(c, 400, "invalid_request", "Invalid query");
      const id = fromPublicId("file", c.req.param("fileId"));
      const url =
        id &&
        (await attachmentUrl(deps, {
          workspaceId: query.data.workspace_id.slice("workspace_".length),
          roomId: query.data.room_id.slice("room_".length),
          id,
        }));
      if (!url) return problem(c, 404, "not_found", "Not found");
      return c.json({
        url: url.url,
        expires_at: url.expiresAt.toISOString(),
      } satisfies z.infer<typeof ConnectorsContract.FileUrlResponse>);
    })
    // #709 (c2b): what an agent's run reads of an attachment, asked by the Run Worker at the time of the run.
    .get("/attachments/:fileId/content", async (c) => {
      const query = ConnectorsContract.AttachmentUrlQuery.safeParse(c.req.query());
      if (!query.success) return problem(c, 400, "invalid_request", "Invalid query");
      const id = fromPublicId("file", c.req.param("fileId"));
      const content =
        id &&
        (await readAttachmentContent(deps, {
          workspaceId: query.data.workspace_id.slice("workspace_".length),
          roomId: query.data.room_id.slice("room_".length),
          id,
        }));
      if (!content) return problem(c, 404, "not_found", "Not found");
      if (content.kind === "unavailable") return problem(c, 503, "unavailable", "The Core is unavailable");
      const body: z.infer<typeof ConnectorsContract.AttachmentContentResponse> =
        content.kind === "image"
          ? { kind: "image", media_type: content.mediaType, data: Buffer.from(content.data).toString("base64") }
          : content;
      return c.json(body);
    })
    // #251, #253: the connector of a Connection an Owner authorized by OAuth, Notion or Google Drive; its id is the
    // Connection's.
    .put("/connectors", async (c) => {
      const body = ConnectorsContract.ConnectorRequest.safeParse(await c.req.json().catch(() => undefined));
      const workspaceId = body.success ? fromPublicId("workspace", body.data.workspace_id) : undefined;
      const connectorId = body.success ? fromPublicId("connection", body.data.connection_id) : undefined;
      const dataSourceId = body.success ? fromPublicId("dataSource", body.data.data_source_id) : undefined;
      const credentialId = body.success ? fromPublicId("credential", body.data.credential_id) : undefined;
      if (!body.success || !workspaceId || !connectorId || !dataSourceId || !credentialId) {
        return problem(c, 400, "invalid_request", "Invalid connector");
      }
      await ensureConnector(deps, {
        workspaceId,
        connectorId,
        provider: body.data.provider,
        dataSourceId,
        credentialId,
      });
      return c.json({ status: "ready" }, 200);
    })
    .get("/connectors/roots", async (c) => {
      const key = connectorKey(c.req.query());
      if (!key) return problem(c, 400, "invalid_request", "Invalid query");
      const roots = await listConnectorRoots(deps, key);
      if (!roots.ok) return connectorProblem(c, roots.error.code);
      return c.json(toRootListResponse(roots.value));
    })
    // #318: an Owner asks for the roots to be read again; the answer is the list as kept, with the read under way.
    .post("/connectors/roots/refresh", async (c) => {
      const body = ConnectorsContract.RootsRefreshRequest.safeParse(await c.req.json().catch(() => undefined));
      const key = body.success ? connectorKey(body.data) : undefined;
      if (!body.success || !key) return problem(c, 400, "invalid_request", "Invalid refresh");
      const roots = await refreshConnectorRoots(deps, key);
      if (!roots.ok) return connectorProblem(c, roots.error.code);
      return c.json(toRootListResponse(roots.value), 202);
    })
    // #298: what is under a node of the source, for the choice of what to sync; a node the account does not see is one
    // that does not exist.
    .get("/connectors/children", async (c) => {
      const query = ConnectorsContract.ChildListQuery.safeParse(c.req.query());
      const key = query.success ? connectorKey(query.data) : undefined;
      if (!query.success || !key) return problem(c, 400, "invalid_request", "Invalid query");
      const children = await listConnectorChildren(deps, { ...key, nodeId: query.data.node_id, kind: query.data.kind });
      if (!children.ok)
        return connectorProblem(c, children.error.code === "node_not_found" ? "not_found" : children.error.code);
      return c.json({
        children: children.value.map((child) => ({ node_id: child.nodeId, kind: child.kind, title: child.title })),
      } satisfies z.infer<typeof ConnectorsContract.ChildListResponse>);
    })
    .put("/connectors/selection", async (c) => {
      const body = ConnectorsContract.SelectionRequest.safeParse(await c.req.json().catch(() => undefined));
      const key = body.success ? connectorKey(body.data) : undefined;
      if (!body.success || !key) return problem(c, 400, "invalid_request", "Invalid selection");
      const selected = await selectConnectorRoots(deps, { ...key, rootIds: body.data.root_ids });
      if (!selected.ok) return connectorProblem(c, selected.error.code);
      return c.json(toSyncResponse(selected.value), 202);
    })
    // #255: an Owner reconnected the Connection; its connector is authorized again and its sync goes on.
    .post("/connectors/reconnected", async (c) => {
      const body = ConnectorsContract.ReconnectedRequest.safeParse(await c.req.json().catch(() => undefined));
      const key = body.success ? connectorKey(body.data) : undefined;
      if (!body.success || !key) return problem(c, 400, "invalid_request", "Invalid reconnection");
      await reconnectConnection(deps, { ...key, accountChanged: body.data.account_changed });
      return c.body(null, 204);
    })
    .get("/connectors/sync", async (c) => {
      const key = connectorKey(c.req.query());
      if (!key) return problem(c, 400, "invalid_request", "Invalid query");
      const sync = await readConnectorSync(deps, key);
      if (!sync) return problem(c, 404, "not_found", "Not found");
      return c.json(toSyncResponse(sync));
    })
    // #298: the documents of a Connection cut at the ceiling of text, or the files its sync skipped, a page at a time.
    .get("/connectors/documents", async (c) => {
      const query = ConnectorsContract.DocumentListQuery.safeParse(c.req.query());
      const key = query.success ? connectorKey(query.data) : undefined;
      if (!query.success || !key) return problem(c, 400, "invalid_request", "Invalid query");
      const page = await listConnectorDocuments(deps, {
        ...key,
        list: query.data.list,
        after: query.data.after,
        limit: query.data.limit,
      });
      if (!page) return problem(c, 404, "not_found", "Not found");
      return c.json({
        documents: page.documents.map((document) => ({
          node_id: document.nodeId,
          kind: document.kind,
          parent_id: document.parentId,
          name: document.name,
          reason: document.reason,
        })),
        next_cursor: page.nextCursor,
      } satisfies z.infer<typeof ConnectorsContract.DocumentListResponse>);
    })
    .get("/files", async (c) => {
      const query = ConnectorsContract.FileListQuery.safeParse(c.req.query());
      const workspaceId = query.success ? fromPublicId("workspace", query.data.workspace_id) : undefined;
      const connectionId = query.success ? fromPublicId("connection", query.data.connection_id) : undefined;
      // #298: the ids of a lookup, bare; the pattern of the query admits only well-formed ones.
      const fileIds = query.data?.file_ids?.split(",").map((id) => fromPublicId("file", id));
      if (workspaceId === undefined || connectionId === undefined || fileIds?.includes(undefined))
        return problem(c, 400, "invalid_request", "Invalid query");
      const files = await listFiles(deps, {
        workspaceId,
        connectionId,
        fileIds: fileIds?.flatMap((id) => (id === undefined ? [] : [id])),
      });
      return c.json({ files: files.map(toStoredFile) } satisfies z.infer<typeof ConnectorsContract.FileListResponse>);
    })
    // #316: an Owner removed the file; it leaves the Core, then the list. A file of another workspace is not found.
    .post("/files/:fileId/remove", async (c) => {
      const body = ConnectorsContract.FileRemovalRequest.safeParse(await c.req.json().catch(() => undefined));
      const workspaceId = body.success ? fromPublicId("workspace", body.data.workspace_id) : undefined;
      const fileId = fromPublicId("file", c.req.param("fileId"));
      if (workspaceId === undefined || fileId === undefined)
        return problem(c, 400, "invalid_request", "Invalid removal");
      const removed = await removeFile(deps, { workspaceId, fileId });
      if (!removed.ok) {
        if (removed.error.code === "not_found") return problem(c, 404, "not_found", "Not found");
        return problem(c, 503, "unavailable", "The Core is unavailable");
      }
      return c.json(removed.value satisfies z.infer<typeof ConnectorsContract.RemovalResponse>);
    })
    // #316: an Owner removed the Connection; its connector stops, its files leave the list, its data source the Core.
    .post("/connections/remove", async (c) => {
      const body = ConnectorsContract.ConnectionRemovalRequest.safeParse(await c.req.json().catch(() => undefined));
      const workspaceId = body.success ? fromPublicId("workspace", body.data.workspace_id) : undefined;
      const connectionId = body.success ? fromPublicId("connection", body.data.connection_id) : undefined;
      const dataSourceId = body.success ? fromPublicId("dataSource", body.data.data_source_id) : undefined;
      if (!workspaceId || !connectionId || !dataSourceId) return problem(c, 400, "invalid_request", "Invalid removal");
      const removed = await removeConnection(deps, { workspaceId, connectionId, dataSourceId });
      if (!removed.ok) return problem(c, 503, "unavailable", "The Core is unavailable");
      return c.json(removed.value satisfies z.infer<typeof ConnectorsContract.RemovalResponse>);
    })
    // #1319: the sums of a workspace's files and attachments, for the API's daily storage snapshot; a POST, because the
    // files chosen one by one may be many.
    .post("/storage", bodyLimit({ maxSize: MAX_BODY_BYTES }), async (c) => {
      const body = ConnectorsContract.StorageUsageRequest.safeParse(await c.req.json().catch(() => undefined));
      const workspaceId = body.success ? fromPublicId("workspace", body.data.workspace_id) : undefined;
      if (!body.success || workspaceId === undefined) return problem(c, 400, "invalid_request", "Invalid query");
      // The schema checked each prefix: what follows it is the bare id (ADR-0013).
      const fileIds = body.data.file_ids.map((id) => id.slice("file_".length));
      const usage = await readStorageUsage(deps.db, workspaceId, fileIds);
      return c.json({
        data_sources: usage.dataSources.map((entry) => ({
          data_source_id: toPublicId("dataSource", entry.dataSourceId),
          files: entry.files,
          file_bytes: entry.fileBytes,
        })),
        attachments: usage.attachments,
        files: usage.files.map((file) => ({ file_id: toPublicId("file", file.id), size_bytes: file.sizeBytes })),
      } satisfies z.infer<typeof ConnectorsContract.StorageUsageResponse>);
    })
    // #250: an address that downloads a file sent, for a few minutes: the API redirects to it whoever may open the
    // file of a citation. The workspace is checked here too, so one workspace never gets another's file.
    .get("/files/:fileId/url", async (c) => {
      const query = ConnectorsContract.FileUrlQuery.safeParse(c.req.query());
      const workspaceId = query.success ? fromPublicId("workspace", query.data.workspace_id) : undefined;
      if (workspaceId === undefined) return problem(c, 400, "invalid_request", "Invalid query");
      const fileId = fromPublicId("file", c.req.param("fileId"));
      const url = fileId === undefined ? undefined : await fileUrl(deps, { workspaceId, fileId });
      if (!url) return problem(c, 404, "not_found", "Not found");
      return c.json({
        url: url.url,
        expires_at: url.expiresAt.toISOString(),
      } satisfies z.infer<typeof ConnectorsContract.FileUrlResponse>);
    });

  return (
    new Hono()
      // ADR-0033: each request in its server span, named by the route's pattern; one log line without query nor body.
      .use(async (c, next) => {
        const startedAt = performance.now();
        const route = () => {
          const path = routePath(c, -1);
          return path === "/*" ? undefined : path;
        };
        await traceRequest(
          c.req.method,
          async () => {
            await next();
            deps.logger.info("request completed", {
              method: c.req.method,
              path: route() ?? "unmatched",
              status: c.res.status,
              durationMs: Math.round(performance.now() - startedAt),
            });
          },
          () => ({ route: route(), status: c.res.status }),
        );
      })
      .get("/health", (c) => c.json({ status: "ok", service: "connectors" }))
      .route("/v1", internal)
      .notFound((c) => problem(c, 404, "not_found", "Not found"))
      .onError((error, c) => {
        deps.logger.error("connectors request failed", errorFields(error));
        return problem(c, 500, "internal", "Internal error");
      })
  );
}
