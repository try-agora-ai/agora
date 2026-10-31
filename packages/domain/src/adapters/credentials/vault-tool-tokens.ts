import { CredentialsContract, toPublicId } from "@agora/contracts";
import { err, ok } from "../../platform/result.ts";
import type { ToolTokens } from "../../ports/tool-tokens.ts";

// #384: the Run Worker's reading of a Tool's token through the vault's internal HTTP API (ADR-0043, ADR-0063), with
// the contract generated from its Rust types. The vault lets the Run Worker read only tokens of provider `mcp`. The
// token travels in the answer's body only; no error carries it.

// The read is one row of the vault's database: a call of the run waits for it, so it is short.
const TIMEOUT_MS = 5_000;

export function createVaultToolTokens(
  options: { url: string; token: string; timeoutMs?: number } | undefined,
): ToolTokens {
  const base = options?.url.replace(/\/+$/, "");
  return {
    async readToolToken(input) {
      // The worker starts without the vault: its Tools are unavailable until it is configured.
      if (options === undefined) return err({ code: "vault_unavailable" as const });
      let response: Response;
      let json: unknown;
      try {
        response = await fetch(`${base}/v1/credentials/access-token`, {
          method: "POST",
          headers: { authorization: `Bearer ${options.token}`, "content-type": "application/json" },
          body: JSON.stringify({
            workspace_id: toPublicId("workspace", input.workspaceId),
            credential_id: toPublicId("credential", input.credentialId),
            ...(input.userId === undefined ? {} : { user_id: toPublicId("user", input.userId) }),
          }),
          signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
        });
        json = await response.json().catch(() => null);
      } catch {
        // The network or the deadline: the vault may come back.
        return err({ code: "vault_unavailable" as const });
      }
      if (response.ok) {
        const answer = CredentialsContract.AccessTokenResponse.safeParse(json);
        if (!answer.success) return err({ code: "vault_unavailable" as const });
        return ok({ token: answer.data.access_token, grant: answer.data.grant });
      }
      const problem = CredentialsContract.Problem.safeParse(json);
      const code = problem.success ? problem.data.code : undefined;
      if (code === "credential_not_found" || code === "credential_invalid") return err({ code });
      // A 401 or 403 is this worker's own configuration, which another call does not fix; the vault logs the status.
      return err({ code: "vault_unavailable" as const });
    },
  };
}
