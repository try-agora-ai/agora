import { closeDb } from "@agora/domain";
import { makeTestDeps, startFakeLinearMcpServer } from "@agora/domain/testing";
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

// fails if: the production composition omits subscriptions, repeats model ids, or loses their internal priority
it("wires subscription flags into the workspace catalog", async () => {
  const { logger } = makeTestDeps();
  const deps = apiDeps(
    loadConfig({
      ...env,
      NODE_ENV: "development",
      SUBSCRIPTION_PROVIDERS: "openai-codex,anthropic",
      SUBSCRIPTION_WORKSPACE_IDS: "internal",
    }),
    logger,
  );
  expect(
    (await Promise.all(deps.modelProviders.map((provider) => provider.listModels({ workspaceId: "internal" }))))
      .flat()
      .map((model) => model.id),
  ).toEqual([
    // #1292: the API key's models, then the subscription's ways, also to the models the API key offers.
    "gpt-6.2-astra",
    "gpt-6.2-sol",
    "gpt-6.1-terra",
    "gpt-6.1-sol",
    "gpt-6-astra",
    "gpt-6-sol",
    "gpt-6-luna",
    "subscription:gpt-6.1-sol",
    "subscription:gpt-6-sol",
    "subscription:gpt-6-luna",
    "subscription:gpt-6-astra",
    "subscription:gpt-5.6-sol",
    "subscription:gpt-5.6-luna",
    "subscription:gpt-5.6-terra",
    "subscription:gpt-5.5",
    "subscription:gpt-5.3-codex",
    "subscription:claude-sonnet-4-6",
  ]);
  expect(
    (await Promise.all(deps.modelProviders.map((provider) => provider.listModels({ workspaceId: "external" }))))
      .flat()
      .map((model) => model.id),
  ).toEqual(["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna"]);
  expect(
    (await Promise.all(deps.modelProviders.map((provider) => provider.listModels({ workspaceId: "internal" }))))
      .flat()
      .filter((model) => model.id.endsWith("gpt-6-luna")),
  ).toEqual([
    { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
    { id: "subscription:gpt-6-luna", name: "GPT-6 Luna (subscription)", provider: "openai-codex" },
  ]);
});

// fails if: OPENAI_MODELS does not narrow the catalog, or a mistyped model starts the API anyway (#646)
it("offers only the OpenAI models OPENAI_MODELS enables", async () => {
  const { logger } = makeTestDeps();
  const deps = apiDeps(loadConfig({ ...env, NODE_ENV: "development", OPENAI_MODELS: " gpt-6-sol, " }), logger);
  expect(
    (await Promise.all(deps.modelProviders.map((provider) => provider.listModels()))).flat().map((model) => model.id),
  ).toEqual(["gpt-6-sol"]);
  expect(() =>
    createDeps(loadConfig({ ...env, NODE_ENV: "development", OPENAI_MODELS: "gpt-5-nano" }), logger),
  ).toThrow("Unknown OpenAI models: gpt-5-nano");
});

// fails if: the API's own Tools' client reaches a server on this machine that development did not allow, or does not
// reach one it allowed (#382, ADR-0063)
it("the API's client of the Tools refuses a host of this machine unless TOOL_SERVER_ALLOWED_HOSTS names it", async () => {
  const { logger } = makeTestDeps();
  const linear = await startFakeLinearMcpServer("lin_api_x");
  restores.push(() => linear.close());
  const access = { url: linear.url, token: "lin_api_x" };

  const strict = apiDeps(loadConfig({ ...env, NODE_ENV: "development" }), logger);
  const refused = await strict.toolServer.listOperations(access);
  const loose = apiDeps(
    loadConfig({ ...env, NODE_ENV: "development", TOOL_SERVER_ALLOWED_HOSTS: linear.host }),
    logger,
  );
  const listed = await loose.toolServer.listOperations(access);

  expect(refused).toEqual({ ok: false, error: { code: "server_refused" } });
  expect(listed.ok && listed.value.map((each) => each.name)).toEqual(["list_issues", "get_issue", "create_issue"]);
  expect(linear.requests.length).toBeGreaterThan(0);
});
