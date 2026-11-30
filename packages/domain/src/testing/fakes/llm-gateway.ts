import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { zstdDecompressSync } from "node:zlib";
import { type FakeOpenAiAnswer, FakeOpenAiResponses } from "./openai-responses.ts";

/** What the fake gateway answers to one call to a model, in the order they arrive. */
export type FakeGatewayAnswer =
  /** The OpenAI Responses API, as the provider answers it through the gateway. */
  | { kind: "openai"; answer: FakeOpenAiAnswer }
  /** Anthropic's Messages API, streamed: a text reply; #1403, or a call of the tool `toolCall` names. */
  | { kind: "anthropic"; text: string; toolCall?: FakeToolCall | undefined }
  /**
   * DeepSeek's Chat Completions, streamed: a text reply. #1302: with `reasoning`, the model's reasoning streamed first
   * as `reasoning_content`, and its tokens counted in the output's as DeepSeek reports them. #1403: with `toolCall`, a
   * call of that tool instead of the text.
   */
  | {
      kind: "deepseek";
      text: string;
      reasoning?: { text: string; tokens: number };
      toolCall?: FakeToolCall | undefined;
    }
  /**
   * An error. With `upstreamStatus`, the provider's, which the gateway passes on with `x-antirion-upstream-status`;
   * without it, the gateway's own refusal (a key it does not know, a model it has no deployment of). `said` is the
   * text of the error, which may echo the conversation.
   */
  | { kind: "error"; status: number; upstreamStatus?: number; said: string };

/** #1403: a call of a tool the model asks for, with its arguments. */
type FakeToolCall = { name: string; args: Record<string, unknown> };

type ReceivedRequest = { path: string; headers: IncomingMessage["headers"]; body: unknown };

/**
 * #1225: the LLM gateway (Antirion, ADR-0141) faked at the network edge: `GET /v1/models` lists the Models the key may
 * use, and each call to a model is answered as the provider's API would through the gateway. The OpenAI answers are
 * those of `FakeOpenAiResponses`, behind it. It fails loudly on a call it was not told to expect.
 */
export class FakeLlmGateway {
  readonly requests: ReceivedRequest[] = [];
  /** The Models the gateway has, as `GET /v1/models` lists them; `null` answers that listing with a 503. */
  models: string[] | null = [];
  private readonly answers: FakeGatewayAnswer[] = [];
  private readonly openai = new FakeOpenAiResponses();
  private openaiUrl = "";
  private readonly server = createServer((request, response) => void this.handle(request, response));
  /** #1403: numbers the tool calls it answers, so each has an id of its own. */
  private toolCalls = 0;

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
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(JSON.stringify(body));
    };
    if (request.method === "GET" && path === "/v1/models") {
      if (this.models === null) return json(503, { error: { message: "unavailable", type: "test" } });
      return json(200, {
        object: "list",
        data: this.models.map((id) => ({ id, object: "model", created: 0, owned_by: "antirion" })),
      });
    }
    const answer = this.answers.shift();
    if (!answer) return json(500, { error: { message: "FakeLlmGateway: unscripted request", type: "test" } });
    if (answer.kind === "error") {
      const headers: Record<string, string> =
        answer.upstreamStatus === undefined ? {} : { "x-antirion-upstream-status": String(answer.upstreamStatus) };
      return json(answer.status, { error: { message: answer.said, type: "test", code: null } }, headers);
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
      const call = answer.toolCall;
      if (call === undefined) {
        send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        send("content_block_delta", { index: 0, delta: { type: "text_delta", text: answer.text } });
      } else {
        this.toolCalls += 1;
        send("content_block_start", {
          index: 0,
          content_block: { type: "tool_use", id: `toolu_fake_${this.toolCalls}`, name: call.name, input: {} },
        });
        send("content_block_delta", {
          index: 0,
          delta: { type: "input_json_delta", partial_json: JSON.stringify(call.args) },
        });
      }
      send("content_block_stop", { index: 0 });
      send("message_delta", {
        delta: { stop_reason: call === undefined ? "end_turn" : "tool_use" },
        usage: { output_tokens: 2 },
      });
      send("message_stop", {});
      response.end();
      return;
    }
    const chunk = (delta: Record<string, unknown>, finish: string | null, usage?: Record<string, unknown>) =>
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
    if (answer.reasoning) chunk({ role: "assistant", reasoning_content: answer.reasoning.text }, null);
    const call = answer.toolCall;
    if (call === undefined) chunk({ role: "assistant", content: answer.text }, null);
    else {
      this.toolCalls += 1;
      const id = `call_fake_${this.toolCalls}`;
      const fn = { name: call.name, arguments: JSON.stringify(call.args) };
      chunk({ role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: fn }] }, null);
    }
    const reasoning = answer.reasoning?.tokens ?? 0;
    chunk({}, call === undefined ? "stop" : "tool_calls", {
      prompt_tokens: 3,
      completion_tokens: 2 + reasoning,
      total_tokens: 5 + reasoning,
      ...(answer.reasoning && { completion_tokens_details: { reasoning_tokens: reasoning } }),
    });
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
