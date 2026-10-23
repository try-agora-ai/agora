import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { afterEach, expect, it } from "vitest";
import { fetchToken, Secrets } from "./secrets.ts";

// #260: every secret the command obtains while it runs enters the registry the report is cleaned with, where it is
// obtained: a token endpoint's answer is read only by `fetchToken`, which registers its tokens first.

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

// fails if: a token of an answer, renewed or exchanged, is handed to the caller without entering the registry
it("registers every token of the answer before giving it", async () => {
  const url = await tokenEndpoint(200, {
    access_token: "ya29.first\nsecondlinecanary",
    refresh_token: "1//refreshcanary",
    id_token: "eyJ.idcanary",
    expires_in: 3599,
    token_type: "Bearer",
  });
  const secrets = new Secrets(["known"]);

  const answer = await fetchToken(secrets, url, { method: "POST" });

  expect(answer).toEqual({
    status: 200,
    accessToken: "ya29.first\nsecondlinecanary",
    refreshToken: "1//refreshcanary",
    rest: { expires_in: 3599, token_type: "Bearer" },
  });
  expect(secrets.values).toEqual(["known", "ya29.first\nsecondlinecanary", "1//refreshcanary", "eyJ.idcanary"]);
});

// fails if: a token in an answer the proof does not take (a refusal, a shape it does not read) escapes the registry
it("registers a token of an answer it does not take, and tells the OAuth code", async () => {
  const url = await tokenEndpoint(400, { error: "invalid_grant", access_token: "leftovercanary" });
  const secrets = new Secrets();

  const answer = await fetchToken(secrets, url, { method: "POST" });

  expect(answer).toEqual({ status: 400, error: "invalid_grant", rest: { error: "invalid_grant" } });
  expect(secrets.values).toEqual(["leftovercanary"]);
});

// fails if: a token that is not a string enters the registry, and every `42` or `false` of a text is taken for a secret
// (the reviewer's round 4: `access_token: 42`, `refresh_token: false`)
it("registers only the tokens that are strings", async () => {
  const url = await tokenEndpoint(200, { access_token: 42, refresh_token: false, id_token: null });
  const secrets = new Secrets();

  const answer = await fetchToken(secrets, url, { method: "POST" });

  expect(secrets.values).toEqual([]);
  expect(answer).toEqual({
    status: 200,
    rest: { access_token: 42, refresh_token: false, id_token: null },
  });
});

// fails if: a source of the proof asks a token endpoint, or reads a token of an answer, without `fetchToken`: the token
// it gets would reach the report unless someone remembered to add it to the registry (the reviewer's round 2)
it("no source of the proof reads a token endpoint's answer but through the registry", () => {
  const folder = new URL("./", import.meta.url);
  const sources = readdirSync(folder).filter((name) => name.endsWith(".ts") && !name.includes(".test."));
  const bypassing = sources.filter((name) => {
    if (name === "secrets.ts") return false;
    const text = readFileSync(new URL(name, folder), "utf8");
    const asksForToken = /\bgrant_type\b/.test(text);
    // A token read from an answer: a property, a key of a schema, an index.
    const readsToken = /\.(?:access|id)_token\b|\b(?:access|id)_token["']?\s*:|\[["'](?:access|id)_token/.test(text);
    return readsToken || (asksForToken && (/\bfetch\(/.test(text) || !/fetchToken\(/.test(text)));
  });

  expect(sources).toContain("google-token.ts");
  expect(sources).toContain("oauth-login.ts");
  expect(bypassing).toEqual([]);
});
