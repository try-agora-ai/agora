import { expect, it } from "vitest";
import { authorizationUrl, withVariable } from "./oauth-login.ts";

const client = { id: "client-1.apps.googleusercontent.com", secret: "canary-secret" };

// fails if: the token the proof reads Drive with has more than the Ágora's own scope, or Google gives no refresh token
it("asks Google for the Ágora's read-only scope, a refresh token and the consent screen", () => {
  const url = new URL(
    authorizationUrl("google", {
      client,
      redirectUri: "http://localhost:5173/api/library/connections/callback",
      state: "s1",
    }),
  );

  expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: client.id,
    redirect_uri: "http://localhost:5173/api/library/connections/callback",
    response_type: "code",
    scope: "https://www.googleapis.com/auth/drive.readonly",
    access_type: "offline",
    prompt: "consent",
    state: "s1",
  });
});

// fails if: the writer's client asks for more than the files it creates
it("asks Google for the writer's only scope, the files it creates", () => {
  const url = new URL(
    authorizationUrl("google-writer", { client, redirectUri: "http://127.0.0.1:4555/", state: "s2" }),
  );

  expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive.file");
  expect(url.searchParams.get("access_type")).toBe("offline");
});

// fails if: Notion is asked for the integration in another way than the Ágora's (ADR-0044: `owner=user`)
it("asks Notion for the Ágora's public integration as the Ágora does", () => {
  const url = new URL(authorizationUrl("notion", { client, redirectUri: "http://localhost:5173/cb", state: "s3" }));

  expect(url.origin + url.pathname).toBe("https://api.notion.com/v1/oauth/authorize");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: client.id,
    redirect_uri: "http://localhost:5173/cb",
    response_type: "code",
    owner: "user",
    state: "s3",
  });
});

// fails if: saving a token drops the other lines of the file, keeps an old value, or writes the name twice
it("a token saved replaces the variable's line and keeps the others", () => {
  const before = "# the proof's secrets\nPROOF_NOTION_ACCESS_TOKEN=old\nPROOF_NOTION_ROOT_PAGE_ID=abc\n";

  expect(withVariable(before, "PROOF_NOTION_ACCESS_TOKEN", "new")).toBe(
    "# the proof's secrets\nPROOF_NOTION_ACCESS_TOKEN=new\nPROOF_NOTION_ROOT_PAGE_ID=abc\n",
  );
  expect(withVariable("", "PROOF_GOOGLE_REFRESH_TOKEN", "1//x")).toBe("PROOF_GOOGLE_REFRESH_TOKEN=1//x\n");
  expect(withVariable("A=1", "B", "2")).toBe("A=1\nB=2\n");
});
