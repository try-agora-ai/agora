import { err, type Result } from "../../platform/result.ts";
import type { ToolOperationsError } from "../../ports/tool-operations.ts";
import type { ToolServer, ToolServerOperation } from "../../ports/tool-server.ts";
import type { ToolTokens } from "../../ports/tool-tokens.ts";

/**
 * #642 (ADR-0077, D4): what the Run Worker does for the API, which never reads a token: reads the token the vault holds
 * for the credential, renewed by the vault when it ended, and lists the server's operations with it. The token stays
 * in this call; only the operations go back.
 */
export async function listCredentialOperations(
  deps: { toolServer: ToolServer; toolTokens: ToolTokens },
  input: { workspaceId: string; credentialId: string; serverUrl: string },
): Promise<Result<ToolServerOperation[], ToolOperationsError>> {
  const token = await deps.toolTokens.readToolToken({
    workspaceId: input.workspaceId,
    credentialId: input.credentialId,
  });
  if (!token.ok) return err({ code: "credential_unavailable" });
  return deps.toolServer.listOperations({ url: input.serverUrl, token: token.value.token });
}
