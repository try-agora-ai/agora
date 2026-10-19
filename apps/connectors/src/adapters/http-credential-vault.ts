import { CredentialsContract, toPublicId } from "@agora/contracts";
import type { CredentialVault } from "../ports/credential-vault.ts";

export type HttpCredentialVaultOptions = { url: string; token: string; timeoutMs: number };

/**
 * The vault's internal API over HTTP (ADR-0043), with the Connectors' token: the only operation the vault lets them do
 * is read an access token. The token travels in the answer's body only; no error carries it. Without `options`, the
 * vault is not configured and answers every token as unavailable.
 */
export function createHttpCredentialVault(options: HttpCredentialVaultOptions | undefined): CredentialVault {
  const base = options?.url.replace(/\/+$/, "");
  return {
    async accessToken(workspaceId, credentialId) {
      // The service starts without the vault (#256): the sources are unavailable until it is configured.
      if (options === undefined) return { ok: false, error: { code: "vault_unavailable" } };
      let response: Response;
      let json: unknown;
      try {
        response = await fetch(`${base}/v1/credentials/access-token`, {
          method: "POST",
          headers: { authorization: `Bearer ${options.token}`, "content-type": "application/json" },
          body: JSON.stringify({
            workspace_id: toPublicId("workspace", workspaceId),
            credential_id: toPublicId("credential", credentialId),
          }),
          signal: AbortSignal.timeout(options.timeoutMs),
        });
        json = await response.json().catch(() => null);
      } catch {
        // The network or the deadline: the vault may come back.
        return { ok: false, error: { code: "vault_unavailable" } };
      }
      if (response.ok) {
        const answer = CredentialsContract.AccessTokenResponse.safeParse(json);
        if (!answer.success) return { ok: false, error: { code: "vault_unavailable" } };
        return { ok: true, value: answer.data.access_token };
      }
      const problem = CredentialsContract.Problem.safeParse(json);
      const code = problem.success ? problem.data.code : undefined;
      if (code === "credential_not_found") return { ok: false, error: { code } };
      if (code === "credential_invalid") return { ok: false, error: { code } };
      // A 401 or 403 is the Connectors' own configuration, which another attempt does not fix; it is told as the vault
      // being unavailable to the sync, and the status is in the vault's own log.
      return { ok: false, error: { code: "vault_unavailable" } };
    },
  };
}
