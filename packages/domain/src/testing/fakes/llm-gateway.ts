import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { zstdDecompressSync } from "node:zlib";
import { type FakeOpenAiAnswer, FakeOpenAiResponses } from "./openai-responses.ts";

/** What the fake gateway answers to one call to a model, in the order they arrive. */
export type FakeGatewayAnswer =
  /** The OpenAI Responses API, as the provider answers it through the gateway. */
  | { kind: "openai"; answer: FakeOpenAiAnswer }
  /** Anthropic's Messages API, streamed: a text reply. */
  | { kind: "anthropic"; text: string }
  /** DeepSeek's Chat Completions, streamed: a text reply. */
  | { kind: "deepseek"; text: string }
  /**
   * The gateway's own refusal, in Vercel's shape (`{ error: { message, type } }`): a key it does not know, no credit, a
   * model it will not serve. `said` is the text of the error, which may echo the conversation.
   */
  | { kind: "gateway_error"; status: number; type: string; said: string }
  /** The provider's error, passed on by the gateway with the provider's own body and status. */
  | { kind: "provider_error"; status: number; provider: "openai" | "anthropic"; said: string };

type ReceivedRequest = { path: string; headers: IncomingMessage["headers"]; body: unknown };

/**
 * #1300: the LLM gateway (Vercel AI Gateway, ADR-0141) faked at the network edge. `GET /v1/models?include_availability`
 * lists models by the gateway's ids (`provider/model`), each with `model_eligibility`, and asks for the key as Vercel
 * does; each call to a model is answered as the provider's API would through the gateway. The OpenAI answers are those
 * of `FakeOpenAiResponses`, behind it. It fails loudly on a call it was not told to expect.
 */
export class FakeLlmGateway {
  readonly requests: ReceivedRequest[] = [];
  /** The models the key may call, by the gateway's ids; `null` answers the listing with a 503. */
  models: string[] | null = [];
  /** Models the gateway lists but the key may not call (no provider key for them): `ineligible`. */
  ineligible: string[] = [];
  /** Whether a request from this runtime is admitted now; `unavailable` as when the team has no balance. */
  admission: "available" | "unavailable" | null = null;
  private readonly answers: FakeGatewayAnswer[] = [];
  private readonly openai = new FakeOpenAiResponses();
  private openaiUrl = "";
  private readonly server = createServer((request, response) => void this.handle(request, response));

  willAnswer(...answers: FakeGatewayAnswer[]): this {
    this.answers.push(...answers);
    return this;
  }

  /** The gateway's address, with no path, as `LLM_GATEWAY_URL` has it. */
  async start(): Promise<string> {
    this.openaiUrl = await this.openai.start();
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    if (address === null || typeof address === "string") throw new Error("the fake gateway is not on a TCP port");
    return `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await this.openai.stop();
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = Buffer.concat(chunks);
    const raw = request.headers["content-encoding"] === "zstd" ? zstdDecompressSync(payload) : payload;
    const path = request.url ?? "";
    this.requests.push({ path, headers: request.headers, body: raw.length > 0 ? JSON.parse(raw.toString()) : null });
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.method === "GET" && path.split("?")[0] === "/v1/models") {
      if (this.models === null) return json(503, { error: { message: "unavailable", type: "test" } });
      // Vercel answers eligibility only to a known key; without it, a 401.
      if (!path.includes("include_availability") || !request.headers.authorization?.startsWith("Bearer ")) {
        return json(401, { error: { message: "Missing Authorization header", type: "authentication_error" } });
      }
      const row = (id: string, status: string) => ({
        id,
        object: "model",
        created: 0,
        owned_by: id.split("/")[0],
        type: "language",
        model_eligibility: { status },
        request_context_availability: this.admission,
      });
      return json(200, {
        object: "list",
        data: [...this.models.map((id) => row(id, "eligible")), ...this.ineligible.map((id) => row(id, "ineligible"))],
      });
    }
    const answer = this.answers.shift();
    if (!answer) return json(500, { error: { message: "FakeLlmGateway: unscripted request", type: "test" } });
    if (answer.kind === "gateway_error") {
      return json(answer.status, { error: { message: answer.said, type: answer.type } });
    }
    if (answer.kind === "provider_error") {
      return json(
        answer.status,
        answer.provider === "anthropic"
          ? { type: "error", error: { type: "overloaded_error", message: answer.said } }
          : { error: { message: answer.said, type: "server_error", param: null, code: null } },
      );
    }
    if (answer.kind === "openai") return this.throughOpenAi(request, path, raw, answer.answer, response);
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    if (answer.kind === "anthropic") {
      const send = (type: string, data: Record<string, unknown>) =>
        response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send("message_start", {
        message: {
          id: "msg_fake",
          type: "message",
          role: "assistant",
          content: [],
          model: "fake",
          stop_reason: null,
          usage: { input_tokens: 3, output_tokens: 0 },
        },
      });
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text: answer.text } });
      send("content_block_stop", { index: 0 });
      send("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } });
      send("message_stop", {});
      response.end();
      return;
    }
    const chunk = (delta: Record<string, unknown>, finish: string | null, usage?: Record<string, number>) =>
      response.write(
        `data: ${JSON.stringify({
          id: "chatcmpl_fake",
          object: "chat.completion.chunk",
          created: 0,
          model: "fake",
          choices: [{ index: 0, delta, finish_reason: finish }],
          ...(usage && { usage }),
        })}\n\n`,
      );
    chunk({ role: "assistant", content: answer.text }, null);
    chunk({}, "stop", { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });
    response.write("data: [DONE]\n\n");
    response.end();
  }

  /** Hands the call to the fake OpenAI behind the gateway and streams its answer back, as the gateway does. */
  private async throughOpenAi(
    request: IncomingMessage,
    path: string,
    raw: Buffer,
    answer: FakeOpenAiAnswer,
    response: ServerResponse,
  ): Promise<void> {
    this.openai.willAnswer(answer);
    const upstream = await fetch(`${this.openaiUrl}${path.replace(/^\/v1/, "")}`, {
      method: request.method ?? "POST",
      headers: { "content-type": "application/json" },
      body: new Uint8Array(raw),
    });
    response.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "text/plain" });
    if (upstream.body) for await (const piece of upstream.body) response.write(piece);
    response.end();
  }
}
