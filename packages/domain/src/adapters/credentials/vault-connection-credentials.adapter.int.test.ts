import { createServer, type IncomingMessage } from "node:http";
import { afterEach, expect, it } from "vitest";
import { createVaultConnectionCredentials } from "./vault-connection-credentials.ts";

const TOKEN = "test-token-of-the-api-service-0000000000";
const WORKSPACE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const CONNECTION = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5";
const CREDENTIAL = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const REDIRECT = "http://web.test/api/library/connections/callback";

type Received = { url: string; headers: IncomingMessage["headers"]; body: unknown };

/** The vault faked at the network edge: answers each path with its status and body, and keeps what it received. */
async function fakeVault(routes: Record<string, { status: number; body: unknown }>) {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      received.push({ url: req.url ?? "", headers: req.headers, body: JSON.parse(raw) });
      const route = routes[req.url ?? ""] ?? { status: 404, body: { code: "not_found" } };
      res.writeHead(route.status, { "content-type": "application/json" });
      res.end(JSON.stringify(route.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the fake vault is not listening on a port");
  return { url: `http://127.0.0.1:${address.port}`, received };
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const problem = (status: number, code: string) => ({
  status,
  body: { type: "about:blank", title: "Problem", status, code },
});

const connectInput = {
  workspaceId: WORKSPACE,
  connectionId: CONNECTION,
  provider: "google_drive" as const,
  code: "the-code-of-the-provider",
  redirectUri: REDIRECT,
};

// fails if: the request leaves out the token, the state or the return address, or the address is not the vault's
it("asks the vault for the authorization address with the caller's token and the state", async () => {
  const vault = await fakeVault({
    "/v1/oauth/authorization-url": { status: 200, body: { authorization_url: "https://accounts.test/auth?state=s" } },
  });
  const credentials = createVaultConnectionCredentials({ url: `${vault.url}/`, token: TOKEN });

  const url = await credentials.authorizationUrl({ provider: "notion", state: "s", redirectUri: REDIRECT });

  expect(url).toEqual({ ok: true, value: "https://accounts.test/auth?state=s" });
  expect(vault.received.map((request) => [request.url, request.headers.authorization, request.body])).toEqual([
    ["/v1/oauth/authorization-url", `Bearer ${TOKEN}`, { provider: "notion", state: "s", redirect_uri: REDIRECT }],
  ]);
});

// fails if: the ids leave without their prefix, or the credential and the account come back in the vault's form
it("exchanges the code through the vault and returns the credential in the ids of the domain, with the account", async () => {
  const vault = await fakeVault({
    "/v1/oauth/connect": {
      status: 201,
      body: {
        credential_id: `credential_${CREDENTIAL}`,
        account: { id: "permission-1", name: null, email: "agora-admin@acme.test" },
      },
    },
  });
  const credentials = createVaultConnectionCredentials({ url: vault.url, token: TOKEN });

  const connected = await credentials.connect(connectInput);

  expect(connected).toEqual({
    ok: true,
    value: { credentialId: CREDENTIAL, account: { id: "permission-1", name: null, email: "agora-admin@acme.test" } },
  });
  expect(vault.received.map((request) => request.body)).toEqual([
    {
      workspace_id: `workspace_${WORKSPACE}`,
      connection_id: `connection_${CONNECTION}`,
      provider: "google_drive",
      code: "the-code-of-the-provider",
      redirect_uri: REDIRECT,
    },
  ]);
});

// fails if: a refusal of the code or a provider down is thrown instead of returned, or another failure quotes the code
it("returns the refusal of the code and the provider down, and throws any other failure without the code", async () => {
  const answers = [problem(422, "code_refused"), problem(502, "provider_unavailable"), problem(401, "unauthorized")];
  const results: unknown[] = [];
  for (const answer of answers) {
    const vault = await fakeVault({ "/v1/oauth/connect": answer });
    const credentials = createVaultConnectionCredentials({ url: vault.url, token: TOKEN });
    results.push(await credentials.connect(connectInput).catch((error: unknown) => String(error)));
  }

  expect(results).toEqual([
    { ok: false, error: { code: "code_refused" } },
    { ok: false, error: { code: "provider_unavailable" } },
    "VaultError: The vault answered 401 unauthorized",
  ]);
});

/** An address where nothing listens: a port taken and let go. */
async function closedPort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${address.port}`;
}

/** A vault that takes the request and never answers: a server without a request handler. */
async function silentVault() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}

// fails if: a vault that cannot be reached, or that does not answer in time, throws instead of provider_unavailable
it("returns provider_unavailable when the vault cannot be reached or does not answer in time", async () => {
  const closed = createVaultConnectionCredentials({ url: await closedPort(), token: TOKEN });
  const silent = createVaultConnectionCredentials({ url: await silentVault(), token: TOKEN, timeoutMs: 50 });

  const results = await Promise.all(
    [closed, silent].map((credentials) => credentials.connect(connectInput).catch((error: unknown) => String(error))),
  );

  expect(results).toEqual([
    { ok: false, error: { code: "provider_unavailable" } },
    { ok: false, error: { code: "provider_unavailable" } },
  ]);
});

// fails if: the retirement leaves without the prefixed ids, a credential already gone is an error, or a vault down throws
it("retires a credential by its prefixed ids, takes one already gone as retired, and returns a vault down", async () => {
  const retired = { status: 200, body: { credential_id: `credential_${CREDENTIAL}`, retired_at_ms: 1 } };
  const results: unknown[] = [];
  const bodies: unknown[] = [];
  for (const answer of [retired, problem(404, "credential_not_found")]) {
    const vault = await fakeVault({ "/v1/credentials/retire": answer });
    const credentials = createVaultConnectionCredentials({ url: vault.url, token: TOKEN });
    results.push(await credentials.retire({ workspaceId: WORKSPACE, credentialId: CREDENTIAL }));
    bodies.push(...vault.received.map((request) => request.body));
  }
  const down = createVaultConnectionCredentials({ url: await closedPort(), token: TOKEN });
  results.push(await down.retire({ workspaceId: WORKSPACE, credentialId: CREDENTIAL }));

  expect(results).toEqual([
    { ok: true, value: undefined },
    { ok: true, value: undefined },
    { ok: false, error: { code: "vault_unavailable" } },
  ]);
  expect(bodies[0]).toEqual({ workspace_id: `workspace_${WORKSPACE}`, credential_id: `credential_${CREDENTIAL}` });
});

// fails if: an API without the vault's address calls somewhere, or starts the flow as if it could finish it
it("fails each call when the vault is not configured", async () => {
  const credentials = createVaultConnectionCredentials(undefined);

  const failed = await credentials
    .authorizationUrl({ provider: "notion", state: "s", redirectUri: REDIRECT })
    .catch((error: unknown) => String(error));

  expect(failed).toBe(
    "ServiceUnavailableError: The vault is not configured: set CREDENTIALS_URL and CREDENTIALS_API_TOKEN",
  );
});

const reconnectInput = {
  workspaceId: WORKSPACE,
  credentialId: CREDENTIAL,
  provider: "notion" as const,
  code: "the-code-of-the-provider",
  redirectUri: REDIRECT,
  sameAccount: true,
};

// fails if: the reconnection leaves without the prefixed ids, the code or the rule of the same account, or the vault's
// refusals and its absence are not told apart, or a code shows in an error (#255); or the account refused is not
// passed on (#298)
it("reconnects through the vault with the rule of the same account, and returns each refusal and the vault down", async () => {
  const account = { id: "notion-ws-1", name: "Acme wiki", email: null };
  const replaced = { status: 200, body: { credential_id: `credential_${CREDENTIAL}`, account, grant: 17 } };
  const other = { id: "notion-ws-2", name: "Globex", email: "agora-admin@globex.com" };
  const mismatch = problem(409, "account_mismatch");
  const results: unknown[] = [];
  const bodies: unknown[] = [];
  for (const answer of [
    replaced,
    { ...mismatch, body: { ...mismatch.body, account: other } },
    problem(422, "code_refused"),
    problem(502, "provider_unavailable"),
    problem(404, "credential_not_found"),
  ]) {
    const vault = await fakeVault({ "/v1/oauth/reconnect": answer });
    const credentials = createVaultConnectionCredentials({ url: vault.url, token: TOKEN });
    results.push(await credentials.reconnect(reconnectInput));
    bodies.push(...vault.received.map((request) => request.body));
  }
  const down = createVaultConnectionCredentials({ url: await closedPort(), token: TOKEN });
  results.push(await down.reconnect(reconnectInput));
  const broken = await fakeVault({ "/v1/oauth/reconnect": problem(500, "internal") });
  const failed = await createVaultConnectionCredentials({ url: broken.url, token: TOKEN })
    .reconnect(reconnectInput)
    .catch((error: unknown) => String(error));

  expect(results).toEqual([
    { ok: true, value: { account, grant: 17 } },
    { ok: false, error: { code: "account_mismatch", account: other } },
    { ok: false, error: { code: "code_refused" } },
    { ok: false, error: { code: "provider_unavailable" } },
    { ok: false, error: { code: "credential_not_found" } },
    { ok: false, error: { code: "provider_unavailable" } },
  ]);
  expect(bodies[0]).toEqual({
    workspace_id: `workspace_${WORKSPACE}`,
    credential_id: `credential_${CREDENTIAL}`,
    provider: "notion",
    code: "the-code-of-the-provider",
    redirect_uri: REDIRECT,
    same_account: true,
  });
  expect(failed).toBe("VaultError: The vault answered 500 internal");
});

// fails if: the invalidation leaves without the grant, its answer is not passed on, or a vault down throws (#255)
it("invalidates a credential by its grant, passes on whether it was, and returns a vault down", async () => {
  const results: unknown[] = [];
  const bodies: unknown[] = [];
  for (const invalidated of [true, false]) {
    const vault = await fakeVault({ "/v1/credentials/invalidate": { status: 200, body: { invalidated } } });
    const credentials = createVaultConnectionCredentials({ url: vault.url, token: TOKEN });
    results.push(await credentials.invalidate({ workspaceId: WORKSPACE, credentialId: CREDENTIAL, grant: 17 }));
    bodies.push(...vault.received.map((request) => request.body));
  }
  const down = createVaultConnectionCredentials({ url: await closedPort(), token: TOKEN });
  results.push(await down.invalidate({ workspaceId: WORKSPACE, credentialId: CREDENTIAL, grant: 17 }));

  expect(results).toEqual([
    { ok: true, value: true },
    { ok: true, value: false },
    { ok: false, error: { code: "vault_unavailable" } },
  ]);
  expect(bodies[0]).toEqual({
    workspace_id: `workspace_${WORKSPACE}`,
    credential_id: `credential_${CREDENTIAL}`,
    grant: 17,
  });
});

// fails if: a Tool's token leaves as anything but an `mcp` credential with the token alone, or its id comes back raw
it("keeps a Tool's token as an mcp credential, with the token alone, and returns a vault down (#382)", async () => {
  const vault = await fakeVault({
    "/v1/credentials": { status: 201, body: { credential_id: `credential_${CREDENTIAL}` } },
  });
  const credentials = createVaultConnectionCredentials({ url: vault.url, token: TOKEN });
  const input = { workspaceId: WORKSPACE, connectionId: CONNECTION, token: "lin_api_x", accountName: "agora-bot" };

  const stored = await credentials.storeToken(input);
  const down = await createVaultConnectionCredentials({ url: await closedPort(), token: TOKEN }).storeToken(input);

  expect([stored, down]).toEqual([
    { ok: true, value: { credentialId: CREDENTIAL } },
    { ok: false, error: { code: "vault_unavailable" } },
  ]);
  expect(vault.received.map((request) => [request.url, request.headers.authorization, request.body])).toEqual([
    [
      "/v1/credentials",
      `Bearer ${TOKEN}`,
      {
        workspace_id: `workspace_${WORKSPACE}`,
        connection_id: `connection_${CONNECTION}`,
        provider: "mcp",
        tokens: { access_token: "lin_api_x", refresh_token: null, access_token_expires_at_ms: null },
        account: { id: "agora-bot", name: "agora-bot", email: null },
      },
    ],
  ]);
});

// fails if: a Tool's new token does not replace the credential's under the grant named, a newer grant, a credential
// gone or a vault down is not said, or one throws
it("replaces a Tool's token under its grant and passes on a newer grant, a credential gone or a vault down (#382)", async () => {
  const metadata = {
    credential_id: `credential_${CREDENTIAL}`,
    connection_id: `connection_${CONNECTION}`,
    provider: "mcp",
    status: "active",
    account: { id: "agora-bot", name: "agora-bot", email: null },
    has_refresh_token: false,
    access_token_expires_at_ms: null,
    created_at_ms: 1,
    updated_at_ms: 2,
    grant: 4,
  };
  const input = {
    workspaceId: WORKSPACE,
    credentialId: CREDENTIAL,
    grant: 3,
    token: "lin_api_y",
    accountName: "agora-bot",
  };
  const vault = await fakeVault({ "/v1/credentials/replace": { status: 200, body: metadata } });
  const superseded = await fakeVault({
    "/v1/credentials/replace": { status: 409, body: { ...problem(409, "credential_superseded").body, grant: 5 } },
  });
  const gone = await fakeVault({ "/v1/credentials/replace": problem(404, "credential_not_found") });

  const results = [
    await createVaultConnectionCredentials({ url: vault.url, token: TOKEN }).replaceToken(input),
    await createVaultConnectionCredentials({ url: superseded.url, token: TOKEN }).replaceToken(input),
    await createVaultConnectionCredentials({ url: gone.url, token: TOKEN }).replaceToken(input),
    await createVaultConnectionCredentials({ url: await closedPort(), token: TOKEN }).replaceToken(input),
  ];

  expect(results).toEqual([
    { ok: true, value: { grant: 4 } },
    { ok: false, error: { code: "credential_superseded", grant: 5 } },
    { ok: false, error: { code: "credential_not_found" } },
    { ok: false, error: { code: "vault_unavailable" } },
  ]);
  expect(vault.received.map((request) => request.body)).toEqual([
    {
      workspace_id: `workspace_${WORKSPACE}`,
      credential_id: `credential_${CREDENTIAL}`,
      grant: 3,
      tokens: { access_token: "lin_api_y", refresh_token: null, access_token_expires_at_ms: null },
      account: { id: "agora-bot", name: "agora-bot", email: null },
    },
  ]);
});

// fails if: the vault's refusal of a catalog client of another issuer reaches the API as a failure, a 500 (#622)
it("returns the vault's refusal of the catalog client's issuer as issuer_refused, and throws it without a client", async () => {
  const vault = await fakeVault({ "/v1/mcp/authorization-url": problem(400, "invalid_request") });
  const credentials = createVaultConnectionCredentials({ url: vault.url, token: TOKEN });
  const input = {
    workspaceId: WORKSPACE,
    connectionId: CONNECTION,
    serverUrl: "https://mcp.linear.test/mcp",
    state: "s",
    redirectUri: REDIRECT,
  };
  const client = {
    clientId: "agora-linear",
    clientSecret: null,
    tokenEndpointAuthMethod: "none" as const,
    issuer: "https://auth.linear.test",
  };

  const withClient = await credentials.mcpAuthorizationUrl({ ...input, client });
  const withoutClient = await credentials.mcpAuthorizationUrl({ ...input, client: null }).catch(String);

  expect(withClient).toEqual({ ok: false, error: { code: "issuer_refused" } });
  expect(withoutClient).toBe("VaultError: The vault answered 400 invalid_request");
});

const AUTHORIZATION = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7";

// fails if: the device code is not asked as the vault's contract says, or its answer is not translated with bare ids
// and a date (#1166)
it("starts a subscription's device code and reads its answer", async () => {
  const vault = await fakeVault({
    "/v1/subscriptions/device-authorization": {
      status: 201,
      body: {
        authorization_id: `deviceauth_${AUTHORIZATION}`,
        verification_uri: "https://auth.openai.com/codex/device",
        user_code: "ABCD-1234",
        interval_seconds: 5,
        expires_at_ms: 1767226500000,
      },
    },
  });
  const credentials = createVaultConnectionCredentials({ url: vault.url, token: TOKEN });

  const started = await credentials.startDeviceAuthorization({ workspaceId: WORKSPACE, connectionId: CONNECTION });

  expect(started).toEqual({
    ok: true,
    value: {
      authorizationId: AUTHORIZATION,
      verificationUri: "https://auth.openai.com/codex/device",
      userCode: "ABCD-1234",
      intervalSeconds: 5,
      expiresAt: new Date(1767226500000),
    },
  });
  expect(vault.received[0]?.body).toEqual({
    workspace_id: `workspace_${WORKSPACE}`,
    connection_id: `connection_${CONNECTION}`,
    provider: "openai_codex",
  });
  expect(vault.received[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
});

// fails if: a connected poll loses the credential or the account, or a pending one carries more than its status (#1166)
it("polls a device code: pending, then connected with the credential and the account", async () => {
  const poll = "/v1/subscriptions/device-authorization/poll";
  const pending = await fakeVault({ [poll]: { status: 200, body: { status: "pending" } } });
  const connected = await fakeVault({
    [poll]: {
      status: 200,
      body: {
        status: "connected",
        credential_id: `credential_${CREDENTIAL}`,
        account: { id: "chatgpt-ada", name: null, email: "ada@acme.test" },
      },
    },
  });
  const input = { workspaceId: WORKSPACE, authorizationId: AUTHORIZATION };

  expect(
    await createVaultConnectionCredentials({ url: pending.url, token: TOKEN }).pollDeviceAuthorization(input),
  ).toEqual({ ok: true, value: { status: "pending" } });
  expect(
    await createVaultConnectionCredentials({ url: connected.url, token: TOKEN }).pollDeviceAuthorization(input),
  ).toEqual({
    ok: true,
    value: {
      status: "connected",
      credentialId: CREDENTIAL,
      account: { id: "chatgpt-ada", name: null, email: "ada@acme.test" },
    },
  });
  expect(connected.received[0]?.body).toEqual({
    workspace_id: `workspace_${WORKSPACE}`,
    authorization_id: `deviceauth_${AUTHORIZATION}`,
  });
});

// fails if: the vault's refusals are not the port's codes: no client, provider down, unknown flow, gone credential
it("translates the vault's refusals of the device code and of the credential's status", async () => {
  const vault = await fakeVault({
    "/v1/subscriptions/device-authorization": problem(501, "provider_not_configured"),
    "/v1/subscriptions/device-authorization/poll": problem(404, "authorization_not_found"),
    "/v1/credentials/metadata": problem(404, "credential_not_found"),
  });
  const credentials = createVaultConnectionCredentials({ url: vault.url, token: TOKEN });

  expect(await credentials.startDeviceAuthorization({ workspaceId: WORKSPACE, connectionId: CONNECTION })).toEqual({
    ok: false,
    error: { code: "provider_not_configured" },
  });
  expect(await credentials.pollDeviceAuthorization({ workspaceId: WORKSPACE, authorizationId: AUTHORIZATION })).toEqual(
    { ok: false, error: { code: "authorization_not_found" } },
  );
  expect(await credentials.credentialStatus({ workspaceId: WORKSPACE, credentialId: CREDENTIAL })).toEqual({
    ok: false,
    error: { code: "credential_not_found" },
  });
});
