import { afterEach, expect, it } from "vitest";
import { FakeGoogleOAuth } from "../testing/fake-google-oauth.ts";
import { refreshGoogleToken } from "./google-token.ts";
import { Secrets } from "./secrets.ts";

const client = { id: "agora-client.apps.googleusercontent.com", secret: "canary-client-secret" };
const REFRESH = "canary-refresh-token";
const ACCESS = "canary-access-token";

let google: FakeGoogleOAuth | undefined;

afterEach(async () => {
  await google?.close();
  google = undefined;
});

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
