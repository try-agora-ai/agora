import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { ToolServerError } from "../../ports/tool-server.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { findCollectionNames } from "./library.repo.ts";
import { listToolOperationRecords, type ToolAccess, type ToolAuthMethod, type ToolRecord } from "./tools.repo.ts";

/** An operation of a Tool as the Owner classifies it (#382): "Read", or "Needs approval" (`write`). */
type ToolOperationView = {
  name: string;
  description: string | null;
  inputSchema: Record<string, unknown>;
  access: ToolAccess;
  /** The server's word that it only reads: a suggestion, never the classification (P7). */
  readOnlyHint: boolean;
};

/**
 * A Tool of the workspace: "Connected by <person> on <date>" under the account the Owner named, its audience (the whole
 * workspace, `null`, or one Collection) and its operations by name. Never its token, which only the vault holds.
 */
export type ToolView = {
  id: string;
  name: string;
  serverUrl: string;
  audience: { collectionId: string; name: string } | null;
  accountName: string;
  connectedBy: { id: string; name: string | null };
  connectedAt: Date;
  /** #390: a run's server refused the token the Tool holds (#384), so it applies in no Room until a new one. */
  needsReconnecting: boolean;
  /** #405: when the server first refused that token; null while it holds a token not refused, or one refused before. */
  needsReconnectingSince: Date | null;
  /** #642: a Tool of OAuth is reconnected by the server's OAuth, one of API key by a new key. */
  authMethod: ToolAuthMethod;
  operations: ToolOperationView[];
};

/** The views of `records`, in their order, with who connected each one and the name of its audience. */
export async function toolViews(db: Db | Tx, auth: AuthContext, records: ToolRecord[]): Promise<ToolView[]> {
  const operations = await listToolOperationRecords(
    db,
    auth,
    records.map((each) => each.id),
  );
  // Who connected it stays known after they leave (ADR-0024), as the Collection of the audience after it is removed.
  const people = await findPeopleNamesEverInWorkspace(db, auth, [...new Set(records.map((each) => each.connectedBy))]);
  const audiences = records.flatMap((each) => (each.audienceCollectionId === null ? [] : [each.audienceCollectionId]));
  const collections = await findCollectionNames(db, auth, audiences);
  return records.map((record) => ({
    id: record.id,
    name: record.name,
    serverUrl: record.serverUrl,
    audience:
      record.audienceCollectionId === null
        ? null
        : { collectionId: record.audienceCollectionId, name: collections.get(record.audienceCollectionId) ?? "" },
    accountName: record.accountName,
    connectedBy: { id: record.connectedBy, name: people.get(record.connectedBy) ?? null },
    connectedAt: record.connectedAt,
    needsReconnecting: record.needsReconnectingGrant === record.credentialGrant,
    // A new token moves the grant on, which clears the day with the mark.
    needsReconnectingSince:
      record.needsReconnectingGrant === record.credentialGrant ? record.needsReconnectingSince : null,
    authMethod: record.authMethod,
    operations: operations
      .filter((operation) => operation.toolId === record.id)
      .map(({ toolId: _, ...operation }) => operation),
  }));
}

/** Why the server was not used, as the Owner's request is refused (#382). */
export type ToolServerRefusal = { code: "tool_server_refused" | "tool_server_unavailable" | "tool_token_refused" };

export function toolServerRefusal(error: ToolServerError): ToolServerRefusal {
  switch (error.code) {
    case "server_refused":
      return { code: "tool_server_refused" };
    case "server_unavailable":
      return { code: "tool_server_unavailable" };
    case "token_refused":
      return { code: "tool_token_refused" };
  }
}
