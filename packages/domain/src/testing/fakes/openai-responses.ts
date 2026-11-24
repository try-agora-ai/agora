import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { zstdDecompressSync } from "node:zlib";

/** What the fake answers to one request, in the order they arrive. */
export type FakeOpenAiAnswer =
  /** #1121: with `after`, the answer waits for it once the request arrived: the test acts while the call is on. */
  | {
      kind: "reply";
      text: string;
      /** #1302: `reasoning`, the part of `output` the model spent reasoning, as OpenAI reports it. */
      usage: { input: number; output: number; cached?: number; reasoning?: number };
      after?: Promise<void> | undefined;
    }
  | { kind: "status"; status: number }
  /** Streams the text a piece at a time and never finishes: the caller has to abort. */
  | { kind: "endless"; piece: string }
  /** #250: asks to call the function `name` with `args`, as the model does to use a tool. */
  | { kind: "tool_call"; name: string; args: Record<string, unknown>; usage: { input: number; output: number } }
  /** #386: asks for several functions in one answer, in order: one batch of tool calls. */
  | {
      kind: "tool_calls";
      calls: Array<{ name: string; args: Record<string, unknown> }>;
      usage: { input: number; output: number };
    }
  /**
   * #302: as `reply`, with ` :cite[<ref>]` after `text`, `<ref>` the first chunk's ref the request carries: a reply
   * that cites what the agent's search found, whose refs the server draws.
   */
  | { kind: "citing_reply"; text: string; usage: { input: number; output: number } }
  /**
   * #302: a whole response, not streamed, whose text is `text`: a structured output is the JSON of its object. #1338:
   * `usage` as in `reply`; left out, 100 tokens in and 10 out.
   */
  | { kind: "json"; text: string; usage?: { input: number; output: number; cached?: number; reasoning?: number } }
  /** #302: a whole response in which the model refuses, with no text. */
  | { kind: "refusal" }
  /** #302: never answers; the caller has to abort. */
  | { kind: "silent" }
  /**
   * #1113: a model that only reports, `text`, unless the request requires a tool call (`tool_choice` other than
   * `auto` or `none`), as the provider enforces it: then it calls `forced`.
   */
  | {
      kind: "reports_unless_forced";
      text: string;
      forced: { name: string; args: Record<string, unknown> };
      usage: { input: number; output: number };
    }
  /**
   * #1113: a model that says it cannot follow a decline's reason whenever it may: a request that names a function in
   * `tool_choice` gets a call of it (`forced` when it is that one); one that requires any tool and offers
   * `cannot_follow_reason` gets a call of it with `why`; one that requires any tool otherwise gets `forced`; a free
   * one gets `text`.
   */
  | {
      kind: "prefers_cannot_follow";
      text: string;
      forced: { name: string; args: Record<string, unknown> };
      why: Record<string, unknown>;
      usage: { input: number; output: number };
    };

/** The `usage` of a whole response, as OpenAI counts it: the cached tokens inside the input, the reasoning in the output. */
function responseUsage(usage: { input: number; output: number; cached?: number; reasoning?: number } | undefined) {
  if (usage === undefined) return { input_tokens: 100, output_tokens: 10, total_tokens: 110 };
  const cached = usage.cached ?? 0;
  return {
    input_tokens: usage.input + cached,
    input_tokens_details: { cached_tokens: cached },
    output_tokens: usage.output,
    output_tokens_details: { reasoning_tokens: usage.reasoning ?? 0 },
    total_tokens: usage.input + cached + usage.output,
  };
}

type ReceivedRequest = { path: string; authorization: string | undefined; body: unknown };

/**
 * OpenAI's Responses API faked at the network edge: a local HTTP server that speaks its streaming format, so the
 * real adapter and the real provider SDK run against it (skill `testes`, "Adaptador"). It fails loudly on a
 * request it was not told to expect.
 */
export class FakeOpenAiResponses {
  readonly requests: ReceivedRequest[] = [];
  /** Requests whose connection the client closed before the answer ended. */
  closedEarly = 0;
  private readonly answers: FakeOpenAiAnswer[] = [];
  private readonly server = createServer((request, response) => void this.handle(request, response));
  private readonly streams = new Set<ServerResponse>();
  private readonly waiters: Array<{ count: number; resolve: () => void }> = [];

  willAnswer(...answers: FakeOpenAiAnswer[]): this {
    this.answers.push(...answers);
    return this;
  }

  /** #1121: resolves once `count` requests arrived, before any is answered. */
  received(count: number): Promise<void> {
    if (this.requests.length >= count) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.waiters.push({ count, resolve });
    return promise;
  }

  /** The base URL to give the adapter (`…/v1`). */
  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    if (address === null || typeof address === "string") throw new Error("the fake OpenAI is not on a TCP port");
    return `http://127.0.0.1:${address.port}/v1`;
  }

  async stop(): Promise<void> {
    for (const stream of this.streams) stream.destroy();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** #1113: what a model of `reports_unless_forced` answers to the request that just arrived. */
  private resolved(answer: FakeOpenAiAnswer | undefined): FakeOpenAiAnswer | undefined {
    if (answer?.kind !== "reports_unless_forced" && answer?.kind !== "prefers_cannot_follow") return answer;
    const body = this.requests.at(-1)?.body;
    const choice = typeof body === "object" && body !== null && "tool_choice" in body ? body.tool_choice : undefined;
    if (choice === undefined || choice === "auto" || choice === "none")
      return { kind: "reply", text: answer.text, usage: answer.usage };
    const named =
      typeof choice === "object" && choice !== null && "name" in choice && typeof choice.name === "string"
        ? choice.name
        : undefined;
    const call = (name: string, args: Record<string, unknown>): FakeOpenAiAnswer => ({
      kind: "tool_call",
      name,
      args,
      usage: answer.usage,
    });
    if (named !== undefined) return call(named, named === answer.forced.name ? answer.forced.args : {});
    const offered = JSON.stringify(
      typeof body === "object" && body !== null && "tools" in body ? body.tools : [],
    ).includes('"cannot_follow_reason"');
    return answer.kind === "prefers_cannot_follow" && offered
      ? call("cannot_follow_reason", answer.why)
      : call(answer.forced.name, answer.forced.args);
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = Buffer.concat(chunks);
    this.requests.push({
      path: request.url ?? "",
      authorization: request.headers.authorization,
      body: JSON.parse(
        (request.headers["content-encoding"] === "zstd" ? zstdDecompressSync(payload) : payload).toString("utf8"),
      ),
    });
    for (const waiter of this.waiters.filter((each) => this.requests.length >= each.count)) {
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
    const answer = this.resolved(this.answers.shift());
    if (!answer) {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "FakeOpenAiResponses: unscripted request", type: "test" } }));
      return;
    }
    if (answer.kind === "status") {
      response.writeHead(answer.status, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: `fake status ${answer.status}`, type: "test", code: null } }));
      return;
    }
    if (answer.kind === "silent") {
      this.streams.add(response);
      response.on("close", () => this.streams.delete(response));
      return;
    }
    if (answer.kind === "json" || answer.kind === "refusal") {
      const content =
        answer.kind === "json"
          ? { type: "output_text", text: answer.text, annotations: [] }
          : { type: "refusal", refusal: "I can't help with that." };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          id: "resp_fake",
          object: "response",
          status: "completed",
          output: [{ id: "msg_fake", type: "message", role: "assistant", status: "completed", content: [content] }],
          usage: responseUsage(answer.kind === "json" ? answer.usage : undefined),
        }),
      );
      return;
    }
    if (answer.kind === "reply" && answer.after !== undefined) await answer.after;
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    this.streams.add(response);
    response.on("close", () => {
      this.streams.delete(response);
      if (!response.writableFinished) this.closedEarly += 1;
    });
    const send = (event: Record<string, unknown>) => response.write(`data: ${JSON.stringify(event)}\n\n`);
    const completed = (usage: { input: number; output: number; cached?: number; reasoning?: number }) => {
      const cached = usage.cached ?? 0;
      send({
        type: "response.completed",
        response: {
          id: "resp_fake",
          status: "completed",
          usage: {
            input_tokens: usage.input + cached,
            input_tokens_details: { cached_tokens: cached },
            output_tokens: usage.output,
            output_tokens_details: { reasoning_tokens: usage.reasoning ?? 0 },
            total_tokens: usage.input + cached + usage.output,
          },
        },
      });
      response.end();
    };
    send({ type: "response.created", response: { id: "resp_fake", status: "in_progress" } });
    if (answer.kind === "tool_call" || answer.kind === "tool_calls") {
      const calls = answer.kind === "tool_call" ? [{ name: answer.name, args: answer.args }] : answer.calls;
      for (const [index, each] of calls.entries()) {
        const suffix = index === 0 ? "" : `_${index}`;
        const call = {
          id: `fc_fake${suffix}`,
          type: "function_call",
          call_id: `call_${this.requests.length}${suffix}`,
          name: each.name,
        };
        send({
          type: "response.output_item.added",
          output_index: index,
          item: { ...call, arguments: "", status: "in_progress" },
        });
        send({
          type: "response.output_item.done",
          output_index: index,
          item: { ...call, arguments: JSON.stringify(each.args), status: "completed" },
        });
      }
      completed(answer.usage);
      return;
    }
    const item = { id: "msg_fake", type: "message", role: "assistant", status: "in_progress", content: [] };
    send({ type: "response.output_item.added", output_index: 0, item });
    if (answer.kind === "endless") {
      const timer = setInterval(() => {
        send({ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: answer.piece });
      }, 20);
      response.on("close", () => clearInterval(timer));
      return;
    }
    const text =
      answer.kind === "citing_reply"
        ? `${answer.text} :cite[${/ref=\\"([^"\\]+)\\"/.exec(JSON.stringify(this.requests.at(-1)?.body))?.[1]}]`
        : answer.text;
    send({ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text });
    send({
      type: "response.output_item.done",
      output_index: 0,
      item: { ...item, status: "completed", content: [{ type: "output_text", text, annotations: [] }] },
    });
    completed(answer.usage);
  }
}
