import { z } from "zod";
import { CollectionId, ConnectionId, UserId } from "./ids.ts";

// The sources an Owner connects by OAuth (#247): Library → Connections. One credential for the whole workspace, kept by
// the vault; the API and the web never see a token.

const SourceProvider = z.enum(["notion", "google_drive"]);

/** Body of `POST /library/connections/start`. */
export const StartConnectionBody = z.strictObject({ provider: SourceProvider });

/**
 * Response of `POST /library/connections/start` and of `POST /library/connections/:connectionId/reconnect` (#255):
 * where the browser goes to authorize at the provider.
 */
export const StartConnectionResponse = z.strictObject({ authorizationUrl: z.url({ protocol: /^https?$/ }) });
export type StartConnectionResponse = z.infer<typeof StartConnectionResponse>;

/**
 * Query of `GET /library/connections/callback`, where the provider sends the browser back: the state, and a code on
 * approval or an error on refusal. A missing state is an invalid one.
 */
export const ConnectionCallbackQuery = z.object({
  state: z.string().max(512).default(""),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().min(1).max(256).optional(),
});

/**
 * Why the return did not connect, in the `error` of the web's address it redirects to: the state is unknown, used,
 * expired or of another person; the person refused at the provider; the provider did not take the code; the provider,
 * the vault or the Connectors did not answer; the person no longer manages the Library. A reconnection (#255) may also
 * find its Connection gone, or Notion authorized for a workspace other than the Connection's.
 */
export const ConnectionErrorCode = z.enum([
  "oauth_state_invalid",
  "oauth_denied",
  "oauth_code_refused",
  "provider_unavailable",
  "forbidden",
  "connection_not_found",
  "reconnect_other_workspace",
]);
export type ConnectionErrorCode = z.infer<typeof ConnectionErrorCode>;

/**
 * #298: beside `error=reconnect_other_workspace`, the account the reconnection refused, as the provider names it: the
 * Notion workspace and the email of who authorized. Never a token.
 */
export const ReconnectRefusedQuery = z.object({
  refused_name: z.string().max(255).optional(),
  refused_email: z.string().max(255).optional(),
});
export type ReconnectRefusedQuery = z.infer<typeof ReconnectRefusedQuery>;

/**
 * A source connected by an Owner: "Connected by <person> on <date>", and the account at the provider (a Notion
 * workspace, a Google account). Always `authorized` here; how its sync stands is read by the Connection (#251).
 */
const ConnectionResponse = z.strictObject({
  id: ConnectionId,
  kind: SourceProvider,
  name: z.string(),
  state: z.enum(["authorized"]),
  connectedBy: z.strictObject({ id: UserId, name: z.string().nullable() }),
  connectedAt: z.iso.datetime(),
  account: z.strictObject({ id: z.string(), name: z.string().nullable(), email: z.string().nullable() }),
});

/** Response of `GET /library/connections`: the oldest first. */
export const ConnectionListResponse = z.strictObject({ connections: z.array(ConnectionResponse) });
export type ConnectionListResponse = z.infer<typeof ConnectionListResponse>;

/**
 * #429: response of `GET /library/connections/:connectionId/collections`, the Connection's "Used by": the Collections
 * that hold any of its content, by name.
 */
export const ConnectionUsersResponse = z.strictObject({
  collections: z.array(z.strictObject({ id: CollectionId, name: z.string() })),
});
export type ConnectionUsersResponse = z.infer<typeof ConnectionUsersResponse>;

/** The Connection of the routes under `/library/connections/:connectionId`. */
export const ConnectionParam = z.strictObject({ connectionId: ConnectionId });

/**
 * A node of a source in the Core's tree: a page or a database of Notion (#251), `notion-<id>` for a page and
 * `notion-database-<id>` for a database, the id with or without its dashes; or a file, a folder or a shared drive of
 * Google Drive (#253), `gdrive-<id>`, as in Dust. Drive's ids are letters, digits, `-` and `_`.
 */
export const SourceNodeId = z
  .string()
  .regex(
    /^(?:notion-(?:database-)?[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}|gdrive-[A-Za-z0-9_-]{1,128})$/,
  );

/** What a root is: a page or a database of Notion, a folder or a shared drive of Google Drive (#253). */
export const SourceRootKind = z.enum(["page", "database", "folder", "shared_drive"]);

/** A root at the top of what the Connection's account sees, and whether the Owner selected it. */
const SourceRootResponse = z.strictObject({
  id: SourceNodeId,
  kind: SourceRootKind,
  title: z.string(),
  selected: z.boolean(),
});

/**
 * Response of `GET /library/connections/:connectionId/roots` and of `POST …/roots/refresh` (#318), by title: the roots
 * as last read, when that read began (null until the first one ends), and whether a read is under way. Google Drive's
 * are read on each request.
 */
export const ConnectionRootListResponse = z.strictObject({
  roots: z.array(SourceRootResponse),
  readAt: z.iso.datetime().nullable(),
  reading: z.boolean(),
});
export type ConnectionRootListResponse = z.infer<typeof ConnectionRootListResponse>;

/**
 * Body of `PUT /library/connections/:connectionId/selection`: the roots to sync, which replace the ones before; what
 * is under each one follows, always dynamic (#2). Empty selects nothing.
 */
export const SelectConnectionRootsBody = z.strictObject({
  // No cap on the roots (D2 of epic #2 sets no limit of documents): they are among those listed, and that list is
  // bounded by how far the Connectors follow Notion's search.
  rootIds: z.array(SourceNodeId).refine((ids) => new Set(ids).size === ids.length, { error: "each root once" }),
});

/**
 * Response of `GET /library/connections/:connectionId/sync` and of the selection: how the sync of the Connection
 * stands, its documents, how many were cut at the ceiling of text (D2 of epic #2), how many failed, and how many files
 * it skipped, by reason (#253): a type the Library does not take, or past 50 MB.
 */
export const ConnectionSyncResponse = z.strictObject({
  /**
   * #255: whether the Connection's credential still works. One that stopped needs reconnecting, and its cycles wait for
   * an Owner to reconnect it: the vault no longer gives the credential, or the provider refused its token.
   */
  connectionState: z.enum(["authorized", "needs_reconnecting"]),
  reconnectReason: z.enum(["credential_invalid", "provider_unauthorized"]).nullable(),
  status: z.enum(["not_started", "syncing", "synced", "error"]),
  selection: z.array(SourceNodeId),
  documents: z.number().int().min(0),
  truncated: z.number().int().min(0),
  failed: z.number().int().min(0),
  skipped: z.strictObject({ unsupportedType: z.number().int().min(0), tooLarge: z.number().int().min(0) }),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  /** Why the sync stopped, as a code, never as a message. */
  errorCode: z.string().nullable(),
  /** #298: since when the Connection needs reconnecting; null while authorized, or when that was not kept. */
  needsReconnectingSince: z.iso.datetime().nullable(),
  /**
   * #317: the sync is delayed by a failure that may resolve itself (the source or the Core down), and goes on by itself
   * once it does: why, as a code, never as a message, and since when; null while nothing delays it.
   */
  delayedCode: z.string().nullable(),
  delayedSince: z.iso.datetime().nullable(),
});
export type ConnectionSyncResponse = z.infer<typeof ConnectionSyncResponse>;

/**
 * #298: query of `GET /library/connections/:connectionId/children`: the node to open, with the kind it was listed with,
 * a root or a node opened before.
 */
export const ConnectionChildListQuery = z.strictObject({ nodeId: SourceNodeId, kind: SourceRootKind });

/**
 * #298: response of `GET /library/connections/:connectionId/children`: what is under the node as the Connection's
 * account sees it now, the pages and databases under a page of Notion or the folders of Google Drive. Shown in the
 * choice of what to sync; a node opened is not one to select.
 */
export const ConnectionChildListResponse = z.strictObject({
  children: z.array(z.strictObject({ id: SourceNodeId, kind: SourceRootKind, title: z.string() })),
});
export type ConnectionChildListResponse = z.infer<typeof ConnectionChildListResponse>;

/**
 * #298: query of `GET /library/connections/:connectionId/documents`: a page of the documents cut at the ceiling of text
 * (`cut`) or of the files the sync skipped (`skipped`), after the `nextCursor` of the page before.
 */
export const ConnectionDocumentListQuery = z.strictObject({
  list: z.enum(["cut", "skipped"]),
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

/**
 * #298: response of `GET /library/connections/:connectionId/documents`: never the text, only the title, where it sits
 * (the title of its parent) and why. A title the Core does not know (yet) is null.
 */
export const ConnectionDocumentListResponse = z.strictObject({
  documents: z.array(
    z.strictObject({
      id: SourceNodeId,
      kind: z.string(),
      title: z.string().nullable(),
      parentTitle: z.string().nullable(),
      reason: z.enum(["cut", "unsupported_type", "too_large"]),
    }),
  ),
  nextCursor: z.uuid().nullable(),
});
export type ConnectionDocumentListResponse = z.infer<typeof ConnectionDocumentListResponse>;
