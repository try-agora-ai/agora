import assert from "node:assert/strict";
import { test } from "node:test";
import { FAKE_OAUTH_CLIENT, FakeOAuth, SOURCE_ACCOUNTS, SOURCE_TOKENS } from "./fake-oauth.ts";

const basic = `Basic ${Buffer.from(`${FAKE_OAUTH_CLIENT.id}:${FAKE_OAUTH_CLIENT.secret}`).toString("base64")}`;

/** The person approves at the provider: the code and the state the browser comes back with. */
async function authorize(oauth: FakeOAuth, provider: "notion" | "google") {
  const query = new URLSearchParams({
    client_id: FAKE_OAUTH_CLIENT.id,
    redirect_uri: "http://localhost:5174/api/library/connections/callback",
    state: "state-of-the-api",
  });
  const response = await fetch(`${oauth.url}/${provider}/authorize?${query}`, { redirect: "manual" });
  assert.equal(response.status, 302);
  const back = new URL(response.headers.get("location") ?? "");
  assert.equal(`${back.origin}${back.pathname}`, "http://localhost:5174/api/library/connections/callback");
  return { code: back.searchParams.get("code") ?? "", state: back.searchParams.get("state") };
}

const notionToken = (oauth: FakeOAuth, code: string) =>
  fetch(`${oauth.url}/notion/token`, {
    method: "POST",
    headers: { authorization: basic, "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "authorization_code", code, redirect_uri: "unused" }),
  });

// fails if: the authorization does not send the browser back with the API's state, or a code is taken twice, or the
// token's answer lacks the workspace the vault reads the account from
test("Notion's fake approves, exchanges each code once, and names the workspace that authorized", async () => {
  const oauth = await new FakeOAuth().start();
  try {
    const { code, state } = await authorize(oauth, "notion");
    assert.equal(state, "state-of-the-api");

    const first = await notionToken(oauth, code);
    const again = await notionToken(oauth, code);

    assert.equal(first.status, 200);
    const answer = await first.json();
    assert.equal(answer.access_token, SOURCE_TOKENS.notion);
    assert.equal(answer.workspace_id, SOURCE_ACCOUNTS.notion.workspaceId);
    assert.equal(again.status, 400);
  } finally {
    await oauth.close();
  }
});

// fails if: Google's code is taken from a client without its secret, or `about` names the account without the token
test("Google's fake exchanges a code for its client only, and `about` names the account of the token", async () => {
  const oauth = await new FakeOAuth().start();
  try {
    const { code } = await authorize(oauth, "google");
    const exchange = (secret: string) =>
      fetch(`${oauth.url}/google/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: FAKE_OAUTH_CLIENT.id, client_secret: secret, code, grant_type: "x" }),
      });

    assert.equal((await exchange("another secret")).status, 401);
    const answer = await (await exchange(FAKE_OAUTH_CLIENT.secret)).json();
    const about = (authorization: string) => fetch(`${oauth.url}/google/about`, { headers: { authorization } });

    assert.equal(answer.access_token, SOURCE_TOKENS.google);
    assert.equal((await about("Bearer another-token")).status, 401);
    assert.deepEqual(await (await about(`Bearer ${SOURCE_TOKENS.google}`)).json(), {
      user: { permissionId: "acme-agora-admin", displayName: "Agora admin", emailAddress: "agora-admin@acme.test" },
    });
  } finally {
    await oauth.close();
  }
});
