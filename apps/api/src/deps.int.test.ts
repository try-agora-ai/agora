import { closeDb } from "@agora/domain";
import { makeTestDeps } from "@agora/domain/testing";
import { afterEach, expect, it } from "vitest";
import { loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";

// Nothing listens there: the mailer is all these tests use, and the connections are closed after each one.
const env = {
  API_DATABASE_URL: "postgres://agora:agora@127.0.0.1:1/agora_nowhere",
  REDIS_URL: "redis://127.0.0.1:1",
  BETTER_AUTH_SECRET: "unused-secret-of-at-least-32-characters",
  BETTER_AUTH_URL: "https://app.example.com/api/auth",
  GOOGLE_CLIENT_ID: "unused",
  GOOGLE_CLIENT_SECRET: "unused",
  MICROSOFT_CLIENT_ID: "unused",
  MICROSOFT_CLIENT_SECRET: "unused",
};

const email = {
  kind: "invite" as const,
  to: "grace@acme.test",
  subject: "Ada invited you to Acme on Ágora",
  text: "Open this link to join: https://app.example.com/invite/secret-token",
};

/** Resend faked at the network edge: every `fetch` answers 200 and is kept, with its URL and key. */
function fakeResendFetch() {
  const requests: Array<{ url: string; authorization: string | null }> = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization") });
    return new Response(JSON.stringify({ id: "email-1" }), { status: 200 });
  };
  restores.push(() => {
    globalThis.fetch = previous;
  });
  return requests;
}

const restores: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const restore of restores.splice(0).reverse()) await restore();
});

/** The dependencies the running API builds from `config`; the test closes their connections. */
function apiDeps(config: ReturnType<typeof loadConfig>, logger: ReturnType<typeof makeTestDeps>["logger"]) {
  const deps = createDeps(config, logger);
  restores.push(async () => {
    await Promise.all([closeDb(deps.db), deps.redis.close()]);
  });
  return deps;
}

// fails if: production, which requires the Resend key, still picks the mailer that only logs
it("in production the emails go to Resend with the configured key", async () => {
  const { logger } = makeTestDeps();
  const requests = fakeResendFetch();
  const config = loadConfig({
    ...env,
    NODE_ENV: "production",
    RESEND_API_KEY: "re_deps_test_key",
    RESEND_FROM: "Ágora <no-reply@tryagora.ai>",
  });

  expect(await apiDeps(config, logger).mailer.send(email)).toBe("sent");

  expect(requests).toEqual([{ url: "https://api.resend.com/emails", authorization: "Bearer re_deps_test_key" }]);
  expect(logger.lines.filter((line) => line.msg === "email not sent: no provider configured")).toEqual([]);
});

// fails if: without a key the API tries Resend, or tells the invite that an email went out
it("without RESEND_API_KEY, outside production, the emails are only logged and reported not sent", async () => {
  const { logger } = makeTestDeps();
  const requests = fakeResendFetch();
  const config = loadConfig({ ...env, NODE_ENV: "development" });

  expect(await apiDeps(config, logger).mailer.send(email)).toBe("not_sent");

  expect(requests).toEqual([]);
  expect(logger.lines.filter((line) => line.msg === "email not sent: no provider configured")).toHaveLength(1);
});
