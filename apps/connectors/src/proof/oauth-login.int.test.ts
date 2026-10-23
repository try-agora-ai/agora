import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { afterEach, expect, it } from "vitest";
import { exchangeCode, type LoginProvider } from "./oauth-login.ts";
import { Secrets } from "./secrets.ts";

// #260: what the exchange of a login's code tells, against a token endpoint at the edge of the network.

let server: Server | undefined;

afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = undefined;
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

const exchange = (provider: LoginProvider, tokenUrl: string) =>
  exchangeCode(provider, {
    client: { id: "client.apps.googleusercontent.com", secret: "client-secret" },
    redirectUri: "http://127.0.0.1:4555/",
    code: "the-code",
    tokenUrl,
    secrets: new Secrets(),
  });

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
