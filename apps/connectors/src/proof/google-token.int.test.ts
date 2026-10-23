import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { afterEach, expect, it } from "vitest";
import { FakeGoogleOAuth } from "../testing/fake-google-oauth.ts";
import { refreshGoogleToken } from "./google-token.ts";
import { Secrets } from "./secrets.ts";

const client = { id: "agora-client.apps.googleusercontent.com", secret: "canary-client-secret" };
const REFRESH = "canary-refresh-token";
const ACCESS = "canary-access-token";

let google: FakeGoogleOAuth | undefined;
let server: Server | undefined;

afterEach(async () => {
  await google?.close();
  google = undefined;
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

const renewAt = (url: string) => refreshGoogleToken({ url, client, refreshToken: REFRESH, secrets: new Secrets() });

// fails if: the proof renews the token with another grant than the vault's, and so proves nothing of the vault's
it("renews the access token with the refresh token, as the vault asks Google", async () => {
  google = await new FakeGoogleOAuth({ client, refreshToken: REFRESH, accessToken: ACCESS }).start();

  const renewed = await refreshGoogleToken({ url: google.url, client, refreshToken: REFRESH, secrets: new Secrets() });

  expect(renewed).toEqual({ ok: true, accessToken: ACCESS });
  expect(google.calls).toBe(1);
});

// fails if: a refresh token Google no longer takes passes, or the refusal carries a secret instead of Google's code
it("a refresh token Google refuses is told by Google's code, without a secret", async () => {
  google = await new FakeGoogleOAuth({ client, refreshToken: REFRESH, accessToken: ACCESS }).start();

  const refused = await refreshGoogleToken({
    url: google.url,
    client,
    refreshToken: "another-refresh-token",
    secrets: new Secrets(),
  });

  expect(refused).toEqual({ ok: false, problem: "Google refused the refresh token: 400 invalid_grant" });
});

// fails if: a client Google does not know passes as a refresh token refused, which sends the founder to the wrong fix
it("a client Google refuses is told apart from the refresh token", async () => {
  google = await new FakeGoogleOAuth({ client, refreshToken: REFRESH, accessToken: ACCESS }).start();

  const refused = await refreshGoogleToken({
    url: google.url,
    client: { ...client, secret: "wrong" },
    refreshToken: REFRESH,
    secrets: new Secrets(),
  });

  expect(refused).toEqual({ ok: false, problem: "Google refused the refresh token: 401 invalid_client" });
});

// fails if: a renewal whose refresh token is not a string passes, an answer the vault does not read (the reviewer's
// round 3: a regression of a395060)
it("a renewal with a refresh token that is not a string is an answer the vault does not read", async () => {
  const url = await tokenEndpoint(200, { access_token: ACCESS, refresh_token: 42, expires_in: 3599 });

  expect(await renewAt(url)).toEqual({
    ok: false,
    problem: "Google renewed the token in an answer the vault does not read",
  });
});

// fails if: a refusal echoes Google's own text, which may hold a secret, instead of its status and a known OAuth code
it("a refusal with an OAuth code that is not a known one is told by its status alone", async () => {
  const url = await tokenEndpoint(400, {
    error: "invalid_grant runtimecanarysecret",
    error_description: "described canary",
  });

  expect(await renewAt(url)).toEqual({
    ok: false,
    problem: "Google refused the refresh token: 400, no known OAuth code",
  });
});
