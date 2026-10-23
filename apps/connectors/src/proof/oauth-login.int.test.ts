import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type Server as TcpServer } from "node:net";
import { afterEach, expect, it } from "vitest";
import { exchangeCode, type LoginProvider } from "./oauth-login.ts";
import { Secrets } from "./secrets.ts";

// #260: what the exchange of a login's code tells, against a token endpoint at the edge of the network.

let server: Server | undefined;
let raw: TcpServer | undefined;

afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = undefined;
  raw?.close();
  raw = undefined;
});

/** A token endpoint that answers `body` with `status`, whatever it is asked. */
async function tokenEndpoint(status: number, body: unknown): Promise<string> {
  server = createServer((_request, response) => {
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("not listening on a TCP port");
  return `http://127.0.0.1:${address.port}/token`;
}

/**
 * A token endpoint that answers with headers no HTTP client takes, holding `echo`: the client's error carries them
 * (in its `cause`), as the reviewer's round 4 found.
 */
async function brokenTokenEndpoint(echo: string): Promise<string> {
  raw = createTcpServer((socket) => {
    socket.once("data", () => {
      socket.end(`HTTP/1.1 200 OK\r\nContent-Length: runtimeheadercanary\r\nX-Echo: ${echo}\r\n\r\n{}`);
    });
  });
  raw.listen(0, "127.0.0.1");
  await once(raw, "listening");
  const address = raw.address();
  if (address === null || typeof address === "string") throw new Error("not listening on a TCP port");
  return `http://127.0.0.1:${address.port}/token`;
}

const exchange = (provider: LoginProvider, tokenUrl: string, secret = "client-secret") =>
  exchangeCode(provider, {
    client: { id: "client.apps.googleusercontent.com", secret },
    redirectUri: "http://127.0.0.1:4555/",
    code: "the-code",
    tokenUrl,
    secrets: new Secrets([secret]),
  });

// fails if: the exchange rejects with the HTTP client's own error, whose `cause` holds the answer's headers, a secret
// already registered among them, for the command to print raw (the reviewer's round 4)
it.each<LoginProvider>(["google", "google-writer", "notion"])(
  "a %s token endpoint whose answer breaks is told as not answering, without its headers",
  async (provider) => {
    const url = await brokenTokenEndpoint("registeredclientcanary");

    expect(await exchange(provider, url, "registeredclientcanary")).toEqual({
      ok: false,
      problem: "the token endpoint did not answer",
    });
  },
);

// fails if: a refusal of the code echoes the provider's own text, which may hold the token it gave with the refusal
// (the reviewer's round 3: `400 invalid_grant runtimecanarysecret` on the login's stderr)
it.each<LoginProvider>(["google", "google-writer", "notion"])(
  "a %s refusal is told by its status alone when its OAuth code is not a known one",
  async (provider) => {
    const url = await tokenEndpoint(400, {
      access_token: "runtimecanarysecret",
      error: "invalid_grant runtimecanarysecret",
      error_description: "described canary",
    });

    expect(await exchange(provider, url)).toEqual({ ok: false, problem: "400, no known OAuth code" });
  },
);

// fails if: a known OAuth code is dropped, and the founder cannot tell a used code from a wrong client
it("a refusal with a known OAuth code tells the status and the code, never the description", async () => {
  const url = await tokenEndpoint(401, { error: "invalid_client", error_description: "described canary" });

  expect(await exchange("google", url)).toEqual({ ok: false, problem: "401 invalid_client" });
});
