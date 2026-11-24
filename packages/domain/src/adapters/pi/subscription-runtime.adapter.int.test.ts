import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { FakeOpenAiResponses } from "../../testing/fakes/openai-responses.ts";
import { createPiAgentRuntime } from "./pi-agent-runtime.ts";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

// fails if: OAuth is not selected, rotated refresh tokens are lost, or concurrent calls refresh the same seed twice
it.each(["openai-codex", "anthropic"])("persists and serializes %s refresh across processes", async (provider) => {
  const directory = await mkdtemp(join(tmpdir(), "agora-611-"));
  directories.push(directory);
  const refreshes: string[] = [];
  const authorizations: string[] = [];
  const access =
    provider === "anthropic"
      ? "sk-ant-oat01-canary"
      : `a.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "test-account" } })).toString("base64url")}.b`;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    if (req.url === "/token") {
      const body = Buffer.concat(chunks).toString();
      refreshes.push(
        body.startsWith("{") ? JSON.parse(body).refresh_token : new URLSearchParams(body).get("refresh_token"),
      );
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ access_token: access, refresh_token: `rotated-${refreshes.length}`, expires_in: 3600 }));
      return;
    }
    authorizations.push(req.headers.authorization ?? "");
    res.setHeader("content-type", "text/event-stream");
    const events =
      provider === "anthropic"
        ? [
            {
              type: "message_start",
              message: {
                id: "msg",
                type: "message",
                role: "assistant",
                model: "claude-sonnet-4-6",
                content: [],
                usage: { input_tokens: 1000, output_tokens: 0 },
              },
            },
            { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
            { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
            { type: "content_block_stop", index: 0 },
            { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 100 } },
            { type: "message_stop" },
          ]
        : [
            {
              type: "response.output_item.added",
              output_index: 0,
              item: { type: "message", id: "msg", role: "assistant", content: [] },
            },
            {
              type: "response.content_part.added",
              output_index: 0,
              content_index: 0,
              part: { type: "output_text", text: "" },
            },
            { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "ok" },
            {
              type: "response.completed",
              response: {
                id: "resp",
                status: "completed",
                output: [],
                usage: { input_tokens: 1000, output_tokens: 100, total_tokens: 1100 },
              },
            },
          ];
    res.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No fake address");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const options = {
    apiKey: "api-canary",
    subscriptions: {
      directory,
      workspaceIds: ["internal"],
      [provider === "anthropic" ? "anthropic" : "codex"]: JSON.stringify({
        type: "oauth",
        access: "expired-canary",
        refresh: "seed",
        expires: 0,
      }),
    },
    baseUrl,
  };
  const script = `
    import { createPiAgentRuntime } from ${JSON.stringify(new URL("./pi-agent-runtime.ts", import.meta.url).href)};
    const original = globalThis.fetch;
    globalThis.fetch = (url, init) => original(String(url).includes('/oauth/token') ? '${baseUrl}/token' : url, init);
    const runtime = createPiAgentRuntime(${JSON.stringify(options)});
    const call = () => runtime.reply({ workspaceId: 'internal', model: '${provider === "anthropic" ? "claude-sonnet-4-6" : "gpt-5.3-codex"}', systemPrompt: 'Answer briefly', messages: ['hi'], signal: new AbortController().signal, afterModelCall: () => true, mayCallModelAgain: () => true, onProgress: () => undefined });
    const reply = (await Promise.all([call(), call()]))[0];
    console.log(JSON.stringify(reply));
  `;
  const original = globalThis.fetch;
  const endpoints: string[] = [];
  vi.stubGlobal("fetch", (url: string | URL | Request, init?: RequestInit) => {
    endpoints.push(String(url));
    return original(String(url).includes("/oauth/token") ? `${baseUrl}/token` : baseUrl, init);
  });
  try {
    const runtime = createPiAgentRuntime({ ...options, baseUrl: undefined });
    const call = () =>
      runtime.reply({
        workspaceId: "internal",
        model: provider === "anthropic" ? "claude-sonnet-4-6" : "gpt-5.3-codex",
        systemPrompt: "Answer briefly",
        messages: ["hi"],
        signal: new AbortController().signal,
        afterModelCall: () => true,
        mayCallModelAgain: () => true,
        onProgress: () => undefined,
      });
    const replies = await Promise.all([call(), call()]);
    const first = { stdout: JSON.stringify(replies[0]), stderr: "" };
    expect(
      endpoints.some((url) =>
        url.startsWith(
          provider === "anthropic"
            ? "https://api.anthropic.com/v1/messages"
            : "https://chatgpt.com/backend-api/codex/responses",
        ),
      ),
    ).toBe(true);
    // #1313: the path the call took goes with its usage.
    expect(JSON.parse(first.stdout)).toMatchObject({
      kind: "finished",
      text: "ok",
      usage: { totalTokens: 1100, billingPath: "subscription" },
    });
    const path = join(directory, `${provider}.json`);
    const saved = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify({ ...saved, expires: 0 }));
    const second = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script]);
    expect(JSON.parse(second.stdout).usage.costUsd).toBeGreaterThan(0);
    expect(refreshes).toEqual(["seed", "rotated-1"]);
    expect(authorizations).toEqual([`Bearer ${access}`, `Bearer ${access}`, `Bearer ${access}`, `Bearer ${access}`]);
    expect((await stat(join(directory, `${provider}.json`))).mode & 0o777).toBe(0o600);
    for (const canary of ["api-canary", "expired-canary", "seed", "rotated-1", "rotated-2", access])
      expect(first.stderr + second.stderr + first.stdout + second.stdout).not.toContain(canary);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// fails if: a forced subscription-only model in another workspace ever reaches a provider
it.each([
  { subscriptions: undefined, workspaceId: "external" },
  {
    subscriptions: { directory: "/unused", workspaceIds: ["internal"], anthropic: "secret-canary" },
    workspaceId: "external",
  },
  { subscriptions: { directory: "/unused", workspaceIds: ["external"] }, workspaceId: "external" },
  {
    subscriptions: { directory: "/unused", workspaceIds: ["internal"], anthropic: "secret-canary" },
    workspaceId: undefined,
  },
])("refuses unavailable subscriptions for $workspaceId", async ({ subscriptions, workspaceId }) => {
  const fake = new FakeOpenAiResponses();
  const options = { apiKey: "api-canary", subscriptions, baseUrl: await fake.start() };
  const runtime = createPiAgentRuntime(options);
  try {
    await expect(
      runtime.reply({
        workspaceId,
        model: "claude-sonnet-4-6",
        systemPrompt: "",
        messages: [],
        signal: new AbortController().signal,
        afterModelCall: () => true,
        mayCallModelAgain: () => true,
        onProgress: () => undefined,
      }),
    ).rejects.toMatchObject({ message: "The model is unavailable", retryable: false, unavailable: true });
    expect(fake.requests).toEqual([]);
  } finally {
    await fake.stop();
  }
});

// fails if: subscription quota and authentication failures are retried, or raw provider errors escape
it.each([
  ["openai-codex", 401, "invalid token canary", false],
  ["openai-codex", 429, "quota exceeded canary", false],
  ["openai-codex", 429, "rate limit canary", true],
  ["openai-codex", 429, "usage_limit_reached canary", false],
  ["openai-codex", 503, "quota is temporarily unavailable canary", true],
  ["anthropic", 0, "network canary", true],
  ["anthropic", 401, "invalid token canary", false],
  ["anthropic", 401, "refresh refused canary", false],
  ["anthropic", 429, "quota exceeded canary", false],
  ["anthropic", 429, "rate limit canary", true],
] as const)("classifies %s status %s (%s)", async (provider, status, message, retryable) => {
  const directory = await mkdtemp(join(tmpdir(), "agora-611-error-"));
  directories.push(directory);
  let calls = 0;
  const server = createServer((_req, res) => {
    calls++;
    if (status === 0) {
      res.destroy();
      return;
    }
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message, type: "rate_limit_error" } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No fake address");
  const access =
    provider === "anthropic"
      ? "sk-ant-oat01-canary"
      : `a.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "test" } })).toString("base64url")}.b`;
  const options = {
    apiKey: "api-canary",
    baseUrl: `http://127.0.0.1:${address.port}`,
    subscriptions: {
      directory,
      workspaceIds: ["internal"],
      [provider === "anthropic" ? "anthropic" : "codex"]: JSON.stringify({
        type: "oauth",
        access,
        refresh: "canary",
        expires: message.startsWith("refresh") ? 0 : 4102444800000,
      }),
    },
  };
  const original = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string | URL | Request, init?: RequestInit) =>
    original(String(url).includes("/oauth/token") ? options.baseUrl : url, init),
  );
  try {
    const runtime = createPiAgentRuntime(options);
    const error = await runtime
      .reply({
        workspaceId: "internal",
        model: provider === "anthropic" ? "claude-sonnet-4-6" : "gpt-5.3-codex",
        systemPrompt: "",
        messages: ["hi"],
        signal: new AbortController().signal,
        afterModelCall: () => true,
        mayCallModelAgain: () => true,
        onProgress: () => undefined,
      })
      .catch((error: unknown) => error);
    expect(error).toMatchObject({
      name: "AgentRuntimeError",
      unavailable: false,
      status: message.startsWith("refresh") || status === 0 ? undefined : status,
      retryable,
    });
    expect(String(error)).not.toContain("canary");
    expect(calls).toBe(1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// fails if: the default API provider loses its explicit key, normal reply or HTTP failure classification
it("preserves API replies and retryable failures without subscriptions", async () => {
  const fake = new FakeOpenAiResponses();
  const runtime = createPiAgentRuntime({ apiKey: "api-canary", baseUrl: await fake.start() });
  const input = {
    model: "gpt-4.1",
    systemPrompt: "",
    messages: ["hi"],
    signal: new AbortController().signal,
    afterModelCall: () => true,
    mayCallModelAgain: () => true,
    onProgress: () => undefined,
  };
  try {
    fake.willAnswer({ kind: "reply", text: "ok", usage: { input: 1, output: 1 } }, { kind: "status", status: 503 });
    await expect(runtime.reply(input)).resolves.toMatchObject({ kind: "finished", text: "ok" });
    await expect(runtime.reply(input)).rejects.toMatchObject({
      message: "The call to the model failed with status 503",
      status: 503,
      retryable: true,
      unavailable: false,
    });
    expect(fake.requests.map((request) => request.authorization)).toEqual(["Bearer api-canary", "Bearer api-canary"]);
  } finally {
    await fake.stop();
  }
});
