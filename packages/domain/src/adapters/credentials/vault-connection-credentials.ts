import { CredentialsContract, fromPublicId, toPublicId } from "@agora/contracts";
import { err, ok } from "../../platform/result.ts";
import type { ConnectionCredentials } from "../../ports/connection-credentials.ts";
import { ServiceUnavailableError } from "../../ports/service-unavailable.ts";

// #247: the OAuth flow through the vault's internal HTTP API (ADR-0043), with the contract generated from its Rust
// types. Only this file knows the vault's paths and its prefixed ids. The code travels in a request body and is never
// part of an error.

// The exchange waits for the provider, which the vault gives 10 s, and then for the vault's own database.
const TIMEOUT_MS = 20_000;

/** Why the vault did not answer: the status and the code of its problem, never its detail. */
class VaultError extends Error {
  override name = "VaultError";
}

/** The vault could not be asked: the connection failed (fetch's `TypeError`) or the deadline passed. */
function unreachable(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError"))
  );
}

export function createVaultConnectionCredentials(
  options: { url: string; token: string; timeoutMs?: number } | undefined,
): ConnectionCredentials {
  const base = options?.url.replace(/\/+$/, "");

  /** The vault's answer: its status and body, parsed by `schema` when it succeeded. */
  async function post<T>(path: string, body: unknown, schema: { parse(value: unknown): T }) {
    // The API starts without the vault, so the rest of it works where the vault is not up yet (#256).
    if (!options) {
      // #652: as the vault down, which the API answers as the Library unavailable.
      throw new ServiceUnavailableError(
        "credentials",
        "The vault is not configured: set CREDENTIALS_URL and CREDENTIALS_API_TOKEN",
      );
    }
    let response: Response;
    let json: unknown;
    try {
      response = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${options.token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
      });
      // A body that is not JSON is a problem without a code; the deadline passing while it arrives is unreachable.
      json = await response.json().catch((error: unknown) => {
        if (error instanceof SyntaxError) return null;
        throw error;
      });
    } catch (error) {
      if (!unreachable(error)) throw error;
      return { ok: false as const, status: 0, code: "unreachable" as const };
    }
    if (response.ok) return { ok: true as const, value: schema.parse(json) };
    const problem = CredentialsContract.Problem.safeParse(json);
    return {
      ok: false as const,
      status: response.status,
      code: problem.success ? problem.data.code : "unknown",
      // #298: the account an `account_mismatch` refused.
      account: problem.success ? (problem.data.account ?? undefined) : undefined,
      // #382: the grant a `credential_superseded` names, the one the credential holds now.
      grant: problem.success ? (problem.data.grant ?? undefined) : undefined,
    };
  }

  return {
    async authorizationUrl(input) {
      const body = { provider: input.provider, state: input.state, redirect_uri: input.redirectUri };
      const answer = await post("/v1/oauth/authorization-url", body, CredentialsContract.AuthorizationUrlResponse);
      if (answer.ok) return ok(answer.value.authorization_url);
      // #255, as the return does (#281): the vault down is the provider down to the Owner, and trying again may work.
      if (answer.code === "unreachable") return err({ code: "provider_unavailable" as const });
      throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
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
        // The vault down is the same to the Owner as the provider down: nothing was kept, and trying again may work.
        if (answer.code === "provider_unavailable" || answer.code === "unreachable") {
          return err({ code: "provider_unavailable" as const });
        }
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

    async reconnect(input) {
      const body = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        credential_id: toPublicId("credential", input.credentialId),
        provider: input.provider,
        code: input.code,
        redirect_uri: input.redirectUri,
        same_account: input.sameAccount,
      };
      const answer = await post("/v1/oauth/reconnect", body, CredentialsContract.ReconnectResponse);
      if (!answer.ok) {
        if (answer.code === "account_mismatch") {
          const refused = answer.account;
          // The vault names the account it refused (#298); one that does not is a broken vault.
          if (refused === undefined) throw new VaultError("The vault refused an account without naming it");
          return err({
            code: "account_mismatch" as const,
            account: { id: refused.id, name: refused.name ?? null, email: refused.email ?? null },
          });
        }
        if (answer.code === "code_refused") return err({ code: "code_refused" as const });
        if (answer.code === "credential_not_found") return err({ code: "credential_not_found" as const });
        // As in `connect` (#281): the vault down is the provider down to the Owner, and nothing was replaced.
        if (answer.code === "provider_unavailable" || answer.code === "unreachable") {
          return err({ code: "provider_unavailable" as const });
        }
        throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
      }
      const { account, grant } = answer.value;
      return ok({ account: { id: account.id, name: account.name ?? null, email: account.email ?? null }, grant });
    },

    async mcpAuthorizationUrl(input) {
      const { client } = input;
      const body = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        connection_id: toPublicId("connection", input.connectionId),
        server_url: input.serverUrl,
        state: input.state,
        redirect_uri: input.redirectUri,
        // #628: the catalog's client goes every time; without it the vault registers a dynamic one in its place.
        client:
          client === null
            ? null
            : {
                client_id: client.clientId,
                client_secret: client.clientSecret,
                token_endpoint_auth_method: client.tokenEndpointAuthMethod,
                issuer: client.issuer,
              },
      };
      const answer = await post("/v1/mcp/authorization-url", body, CredentialsContract.AuthorizationUrlResponse);
      if (answer.ok) return ok(answer.value.authorization_url);
      if (answer.code === "server_address_refused") return err({ code: "server_refused" as const });
      if (answer.code === "registration_unavailable") return err({ code: "registration_unavailable" as const });
      // #622: with a body this adapter builds, the one request the vault refuses is a catalog client whose issuer is not
      // the authorization server the server names (#628); it says so only in the detail, which is never read here.
      if (answer.code === "invalid_request" && client !== null) return err({ code: "issuer_refused" as const });
      if (answer.code === "provider_unavailable" || answer.code === "unreachable") {
        return err({ code: "provider_unavailable" as const });
      }
      throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
    },

    async mcpConnect(input) {
      const body = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        connection_id: toPublicId("connection", input.connectionId),
        state: input.state,
        code: input.code,
        redirect_uri: input.redirectUri,
        ...(input.userId === undefined ? {} : { user_id: toPublicId("user", input.userId) }),
      };
      const answer = await post("/v1/mcp/connect", body, CredentialsContract.ConnectResponse);
      if (!answer.ok) {
        // The vault's pending authorization expired or was taken: to the Owner, the code was not taken.
        if (answer.code === "code_refused" || answer.code === "authorization_not_found") {
          return err({ code: "code_refused" as const });
        }
        if (answer.code === "provider_unavailable" || answer.code === "unreachable") {
          return err({ code: "provider_unavailable" as const });
        }
        throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
      }
      const credentialId = fromPublicId("credential", answer.value.credential_id);
      if (credentialId === undefined) throw new VaultError("The vault answered an id that is not a credential");
      return ok({ credentialId });
    },

    async invalidate(input) {
      const body = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        credential_id: toPublicId("credential", input.credentialId),
        grant: input.grant,
      };
      const answer = await post("/v1/credentials/invalidate", body, CredentialsContract.InvalidateCredentialResponse);
      if (answer.ok) return ok(answer.value.invalidated);
      if (answer.code === "unreachable") return err({ code: "vault_unavailable" as const });
      throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
    },

    // #382: a Tool's token, kept alone as an `mcp` credential, under the account the Owner named (ADR-0063).
    async storeToken(input) {
      const body = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        connection_id: toPublicId("connection", input.connectionId),
        provider: "mcp",
        tokens: { access_token: input.token, refresh_token: null, access_token_expires_at_ms: null },
        account: { id: input.accountName, name: input.accountName, email: null },
      };
      const answer = await post("/v1/credentials", body, CredentialsContract.StoreCredentialResponse);
      if (!answer.ok) {
        if (answer.code === "unreachable") return err({ code: "vault_unavailable" as const });
        throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
      }
      const credentialId = fromPublicId("credential", answer.value.credential_id);
      if (credentialId === undefined) throw new VaultError("The vault answered an id that is not a credential");
      return ok({ credentialId });
    },

    async replaceToken(input) {
      const body = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        credential_id: toPublicId("credential", input.credentialId),
        grant: input.grant,
        tokens: { access_token: input.token, refresh_token: null, access_token_expires_at_ms: null },
        account: { id: input.accountName, name: input.accountName, email: null },
      };
      const answer = await post("/v1/credentials/replace", body, CredentialsContract.CredentialMetadata);
      if (answer.ok) return ok({ grant: answer.value.grant });
      if (answer.code === "credential_superseded") {
        // The vault names the grant it holds now; one that does not is a broken vault.
        if (answer.grant === undefined) throw new VaultError("The vault refused a grant without naming its own");
        return err({ code: "credential_superseded" as const, grant: answer.grant });
      }
      if (answer.code === "credential_not_found") return err({ code: "credential_not_found" as const });
      if (answer.code === "unreachable") return err({ code: "vault_unavailable" as const });
      throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
    },

    async mcpPersonalAuthorizationUrl(input) {
      const body = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        connection_id: toPublicId("connection", input.connectionId),
        user_id: toPublicId("user", input.userId),
        state: input.state,
        redirect_uri: input.redirectUri,
      };
      const answer = await post(
        "/v1/mcp/personal-authorization-url",
        body,
        CredentialsContract.AuthorizationUrlResponse,
      );
      if (answer.ok) return ok(answer.value.authorization_url);
      if (answer.code === "credential_not_found") return err({ code: "not_connected" as const });
      if (answer.code === "unreachable" || answer.code === "provider_unavailable") {
        return err({ code: "provider_unavailable" as const });
      }
      throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
    },

    async startDeviceAuthorization(input) {
      const body = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        connection_id: toPublicId("connection", input.connectionId),
        provider: "openai_codex",
      };
      const answer = await post(
        "/v1/subscriptions/device-authorization",
        body,
        CredentialsContract.DeviceAuthorizationResponse,
      );
      if (!answer.ok) {
        if (answer.code === "provider_not_configured") return err({ code: "provider_not_configured" as const });
        if (answer.code === "provider_unavailable" || answer.code === "unreachable") {
          return err({ code: "provider_unavailable" as const });
        }
        throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
      }
      const authorizationId = fromPublicId("deviceAuthorization", answer.value.authorization_id);
      if (authorizationId === undefined) throw new VaultError("The vault answered an id that is not a device code");
      return ok({
        authorizationId,
        verificationUri: answer.value.verification_uri,
        userCode: answer.value.user_code,
        intervalSeconds: answer.value.interval_seconds,
        expiresAt: new Date(answer.value.expires_at_ms),
      });
    },

    async pollDeviceAuthorization(input) {
      const body = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        authorization_id: toPublicId("deviceAuthorization", input.authorizationId),
      };
      const answer = await post(
        "/v1/subscriptions/device-authorization/poll",
        body,
        CredentialsContract.DeviceAuthorizationPollResponse,
      );
      if (!answer.ok) {
        if (answer.code === "authorization_not_found") return err({ code: "authorization_not_found" as const });
        if (answer.code === "provider_unavailable" || answer.code === "unreachable") {
          return err({ code: "provider_unavailable" as const });
        }
        throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
      }
      const { status, credential_id, account } = answer.value;
      if (status !== "connected") return ok({ status });
      const credentialId = credential_id === undefined ? undefined : fromPublicId("credential", credential_id);
      if (credentialId === undefined || account === undefined) {
        throw new VaultError("The vault answered connected without a credential");
      }
      return ok({
        status,
        credentialId,
        account: { id: account.id, name: account.name ?? null, email: account.email ?? null },
      });
    },

    async credentialStatus(input) {
      const body = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        credential_id: toPublicId("credential", input.credentialId),
      };
      const answer = await post("/v1/credentials/metadata", body, CredentialsContract.CredentialMetadata);
      if (!answer.ok) {
        if (answer.code === "credential_not_found") return err({ code: "credential_not_found" as const });
        if (answer.code === "unreachable") return err({ code: "vault_unavailable" as const });
        throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
      }
      return ok(answer.value.status);
    },

    async retire(input) {
      const body = {
        workspace_id: toPublicId("workspace", input.workspaceId),
        credential_id: toPublicId("credential", input.credentialId),
        ...(input.userId === undefined ? {} : { user_id: toPublicId("user", input.userId) }),
      };
      const answer = await post("/v1/credentials/retire", body, CredentialsContract.RetireCredentialResponse);
      if (answer.ok || answer.code === "credential_not_found") return ok(undefined);
      if (answer.code === "unreachable") return err({ code: "vault_unavailable" as const });
      throw new VaultError(`The vault answered ${answer.status} ${answer.code}`);
    },
  };
}
