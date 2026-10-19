import { toPublicId } from "@agora/contracts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FakeVault, VAULT_TOKEN } from "../testing/fake-vault.ts";
import { createHttpCredentialVault } from "./http-credential-vault.ts";

// #251: the Connectors read a Connection's access token from the vault, and nothing else.

const workspaceId = "0199e5c2-0000-7000-8000-0000000000a1";
const otherWorkspaceId = "0199e5c2-0000-7000-8000-0000000000a2";
const credentialId = "0199e5c2-0000-7000-8000-0000000000c1";
const invalidCredentialId = "0199e5c2-0000-7000-8000-0000000000c2";

let vault: FakeVault;
beforeEach(async () => {
  vault = await new FakeVault().start();
  vault
    .keep({
      workspaceId: toPublicId("workspace", workspaceId),
      credentialId: toPublicId("credential", credentialId),
      accessToken: "secret_notion_token",
      status: "active",
    })
    .keep({
      workspaceId: toPublicId("workspace", workspaceId),
      credentialId: toPublicId("credential", invalidCredentialId),
      accessToken: "secret_revoked_token",
      status: "invalid",
    });
});
afterEach(() => vault.close());

// fails if: the token is not read with the Connectors' token and the prefixed ids, or a refusal is not told apart
it("reads the access token of a credential, and tells apart one of another workspace, an invalid one and the vault down", async () => {
  const client = createHttpCredentialVault({ url: `${vault.url}/`, token: VAULT_TOKEN, timeoutMs: 5_000 });

  expect(await client.accessToken(workspaceId, credentialId)).toEqual({ ok: true, value: "secret_notion_token" });
  expect(await client.accessToken(otherWorkspaceId, credentialId)).toEqual({
    ok: false,
    error: { code: "credential_not_found" },
  });
  expect(await client.accessToken(workspaceId, invalidCredentialId)).toEqual({
    ok: false,
    error: { code: "credential_invalid" },
  });
  const url = vault.url;
  await vault.close();
  vault = await new FakeVault().start();
  const down = createHttpCredentialVault({ url, token: VAULT_TOKEN, timeoutMs: 5_000 });
  expect(await down.accessToken(workspaceId, credentialId)).toEqual({
    ok: false,
    error: { code: "vault_unavailable" },
  });
});

// fails if: the Connectors started without the vault's address throw, instead of answering the vault as unavailable
it("without the vault's address, every token is unavailable", async () => {
  expect(await createHttpCredentialVault(undefined).accessToken(workspaceId, credentialId)).toEqual({
    ok: false,
    error: { code: "vault_unavailable" },
  });
});
