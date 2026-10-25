import { createServer, type IncomingMessage } from "node:http";
import { afterEach, expect, it } from "vitest";
import { createVaultToolTokens } from "./vault-tool-tokens.ts";

// #384: the Run Worker reads a Tool's token from the vault (ADR-0063), faked here at the network edge.

const CALLER = "test-token-of-the-run-worker-000000000000";
const WORKSPACE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const CREDENTIAL = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const TOOL_TOKEN = "lin_api_zzcanary-token-7f3a";

type Received = { url: string; headers: IncomingMessage["headers"]; body: unknown };

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function fakeVault(answer: { status: number; body: unknown }) {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      received.push({ url: req.url ?? "", headers: req.headers, body: JSON.parse(raw) });
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer.body));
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

const problem = (status: number, code: string) => ({
  status,
  body: { type: "about:blank", title: "Problem", status, code },
});

const input = { workspaceId: WORKSPACE, credentialId: CREDENTIAL };

// fails if: the read goes elsewhere, without the Run Worker's token or the prefixed ids, or the token is not returned
// with the grant it came from, which a refusal of it marks
it("reads the token of the credential, and its grant, with the Run Worker's token", async () => {
  const vault = await fakeVault({
    status: 200,
    body: { access_token: TOOL_TOKEN, access_token_expires_at_ms: null, grant: 2 },
  });

  const read = await createVaultToolTokens({ url: vault.url, token: CALLER }).readToolToken(input);

  expect(read).toEqual({ ok: true, value: { token: TOOL_TOKEN, grant: 2 } });
  expect(vault.received).toEqual([
    {
      url: "/v1/credentials/access-token",
      headers: expect.objectContaining({ authorization: `Bearer ${CALLER}` }),
      body: { workspace_id: `workspace_${WORKSPACE}`, credential_id: `credential_${CREDENTIAL}` },
    },
  ]);
});

// fails if: a refusal of the vault is taken for a token, or every refusal looks the same to the Tool Gateway
it.each([
  { answer: problem(404, "credential_not_found"), code: "credential_not_found" },
  { answer: problem(409, "credential_invalid"), code: "credential_invalid" },
  { answer: problem(403, "forbidden"), code: "vault_unavailable" },
  { answer: problem(500, "internal"), code: "vault_unavailable" },
  { answer: { status: 200, body: { unexpected: true } }, code: "vault_unavailable" },
])("a vault answering $answer.status gives $code", async ({ answer, code }) => {
  const vault = await fakeVault(answer);

  const read = await createVaultToolTokens({ url: vault.url, token: CALLER }).readToolToken(input);

  expect(read).toEqual({ ok: false, error: { code } });
});

// fails if: a worker without the vault configured throws instead of telling the Tool unavailable
it("without the vault configured, every read is unavailable and nothing is sent", async () => {
  const read = await createVaultToolTokens(undefined).readToolToken(input);

  expect(read).toEqual({ ok: false, error: { code: "vault_unavailable" } });
});

// fails if: a vault that does not answer holds the call past its deadline, or the error leaks as a throw
it("a vault that does not answer in time is unavailable", async () => {
  const server = createServer(() => undefined);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("not listening on a port");

  const tokens = createVaultToolTokens({ url: `http://127.0.0.1:${address.port}`, token: CALLER, timeoutMs: 100 });

  expect(await tokens.readToolToken(input)).toEqual({ ok: false, error: { code: "vault_unavailable" } });
});
