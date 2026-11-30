import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { ToolServerError } from "../../ports/tool-server.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { findCollectionNames } from "./library.repo.ts";
import { operationSchemaProblem } from "./operation-schema.ts";
import {
  type ClassifiedBy,
  countToolAccounts,
  listToolOperationRecords,
  type ToolAccess,
  type ToolAccountMode,
  type ToolAuthMethod,
  type ToolRecord,
} from "./tools.repo.ts";

/** An operation of a Tool as classified (ADR-0168) and as the Owner corrects it (#382). */
type ToolOperationView = {
  name: string;
  description: string | null;
  inputSchema: Record<string, unknown>;
  access: ToolAccess;
  /** The server's word that it only reads: a suggestion, never the classification (P7). */
  readOnlyHint: boolean;
  /** ADR-0168: where `access` came from. */
  classifiedBy: ClassifiedBy;
  /** #1402: why no run is offered it, its schema being one the run cannot offer; `null` when it can be. */
  problem: string | null;
};

/**
 * A Tool of the workspace: "Connected by <person> on <date>" under the account the Owner named, its audience (the whole
 * workspace, `null`, or one Collection) and its operations by name. Never its token, which only the vault holds.
 */
export type ToolView = {
  id: string;
  name: string;
  /** #1401 (ADR-0166): the stable start of the names of its actions. */
  prefix: string;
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
  /** #624 (ADR-0078): the shared account, or each member's own. */
  accountMode: ToolAccountMode;
  /** #624: how many people connected their own account on a personal Tool; never who. 0 for a shared Tool. */
  connectedAccounts: number;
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
  const accounts = await countToolAccounts(
    db,
    auth,
    records.filter((each) => each.accountMode === "personal").map((each) => each.id),
  );
  return records.map((record) => ({
    id: record.id,
    name: record.name,
    prefix: record.prefix,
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
    accountMode: record.accountMode,
    connectedAccounts: accounts.get(record.id) ?? 0,
    operations: operations
      .filter((operation) => operation.toolId === record.id)
      .map(({ toolId: _, ...operation }) => ({ ...operation, problem: operationSchemaProblem(operation.inputSchema) })),
  }));
}

/** Why the server was not used, as the Owner's request is refused (#382). */
export type ToolServerRefusal = { code: "tool_server_refused" | "tool_server_unavailable" | "tool_token_refused" };

export function toolServerRefusal(error: ToolServerError): ToolServerRefusal {
  switch (error.code) {
    case "server_refused":
      return { code: "tool_server_refused" };
    case "server_unavailable":
    case "rate_limited":
    case "operation_missing":
      return { code: "tool_server_unavailable" };
    // #1402: a token that cannot even list the operations is no token for the Tool, whether 401 or 403.
    case "token_refused":
    case "forbidden":
      return { code: "tool_token_refused" };
  }
}
