// #642 (ADR-0077, D4 of epic #618): the operations of a Tool connected by OAuth, listed by the Run Worker, which alone
// may read the token of its credential; the API, which never reads one, asks through this port and gets only the
// operations. The implementation runs a short workflow on the Run Worker; no type of Temporal appears here.

import type { Result } from "../platform/result.ts";
import type { ToolServerError, ToolServerOperation } from "./tool-server.ts";

/**
 * Why no list came back: the server's refusals (`ToolServerError`), or `credential_unavailable`: the vault gave no token
 * (invalid, gone or not answering), or the Run Worker could not be asked in time.
 */
export type ToolOperationsError = ToolServerError | { code: "credential_unavailable" };

export type ToolOperations = {
  /** Every operation the server at `serverUrl` offers to the token of the credential `credentialId` holds now. */
  listWithCredential(input: {
    workspaceId: string;
    credentialId: string;
    serverUrl: string;
  }): Promise<Result<ToolServerOperation[], ToolOperationsError>>;
  /** Ends the connection; for the shutdown of whoever holds it. */
  close(): Promise<void>;
};
