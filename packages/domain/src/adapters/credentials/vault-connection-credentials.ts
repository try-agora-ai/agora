import { CredentialsContract, fromPublicId, toPublicId } from "@agora/contracts";
import { err, ok } from "../../platform/result.ts";
import type { ConnectionCredentials } from "../../ports/connection-credentials.ts";

// #247: the OAuth flow through the vault's internal HTTP API (ADR-0043), with the contract generated from its Rust
// types. Only this file knows the vault's paths and its prefixed ids. The code travels in a request body and is never
// part of an error.

// The exchange waits for the provider, which the vault gives 10 s, and then for the vault's own database.
const TIMEOUT_MS = 20_000;

/** Why the vault did not answer: the status and the code of its problem, never its detail. */
class VaultError extends Error {
  override name = "VaultError";
}

export function createVaultConnectionCredentials(
  options: { url: string; token: string } | undefined,
): ConnectionCredentials {
  const base = options?.url.replace(/\/+$/, "");

  /** The vault's answer: its status and body, parsed by `schema` when it succeeded. */
  async function post<T>(path: string, body: unknown, schema: { parse(value: unknown): T }) {
    // The API starts without the vault, so the rest of it works where the vault is not up yet (#256).
    if (!options) {
      throw new VaultError("The vault is not configured: set CREDENTIALS_URL and CREDENTIALS_API_TOKEN");
    }
    const response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${options.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json: unknown = await response.json().catch(() => null);
    if (response.ok) return { ok: true as const, value: schema.parse(json) };
    const problem = CredentialsContract.Problem.safeParse(json);
    return { ok: false as const, status: response.status, code: problem.success ? problem.data.code : "unknown" };
  }

  return {
    async authorizationUrl(input) {
      const body = { provider: input.provider, state: input.state, redirect_uri: input.redirectUri };
      const answer = await post("/v1/oauth/authorization-url", body, CredentialsContract.AuthorizationUrlResponse);
      if (!answer.ok) throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
      return answer.value.authorization_url;
    },

    async connect(input) {
      const body = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        connection_id: toPublicId("connection", input.connectionId),
        provider: input.provider,
        code: input.code,
        redirect_uri: input.redirectUri,
      };
      const answer = await post("/v1/oauth/connect", body, CredentialsContract.ConnectResponse);
      if (!answer.ok) {
        if (answer.code === "code_refused") return err({ code: "code_refused" as const });
        if (answer.code === "provider_unavailable") return err({ code: "provider_unavailable" as const });
        throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
      }
      const credentialId = fromPublicId("credential", answer.value.credential_id);
      // The contract's schema checked the prefix already; a mismatch is a broken vault.
      if (credentialId === undefined) throw new VaultError("The vault answered an id that is not a credential");
      const { account } = answer.value;
      return ok({
        credentialId,
        account: { id: account.id, name: account.name ?? null, email: account.email ?? null },
      });
    },
  };
}
