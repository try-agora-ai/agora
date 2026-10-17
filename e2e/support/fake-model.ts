import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

// OpenAI's Responses API faked at the network edge for the demo and its end-to-end test (#23): the real run worker,
// with its real agent runtime (pi) and provider SDK, points OPENAI_BASE_URL here. No real model is ever called.

/** What the fake answers to one request. */
export type FakeModelAnswer =
  /** The reply, streamed as OpenAI streams it, once `after` settles: the delay is the test's to control. */
  | { kind: "reply"; text: string; after?: Promise<void> }
  /** An error status, as a provider that is down answers (503) or one that refuses the request (401). */
  | { kind: "status"; status: number };

type FakeModelOptions = {
  /** Answers each request in turn; once they run out, `fallback` answers, and without one the request gets a 500. */
  script?: FakeModelAnswer[];
  fallback?: () => FakeModelAnswer;
};

/** The usage each reply reports, so a run has a cost to show (#22). */
const USAGE = { input_tokens: 420, input_tokens_details: { cached_tokens: 0 }, output_tokens: 60, total_tokens: 480 };

export class FakeModel {
  /** How many requests arrived, answered or not. */
  received = 0;
  /** Requests whose connection the client closed before the answer ended: a worker that stopped mid-reply. */
  abandoned = 0;
  private readonly script: FakeModelAnswer[];
  private readonly fallback: (() => FakeModelAnswer) | undefined;
  private readonly waiters: Array<{ count: number; resolve: () => void }> = [];
  private readonly open = new Set<ServerResponse>();
  private readonly server = createServer((request, response) => {
    // A client that drops the connection mid-body rejects the read: only that request ends, the fake goes on.
    this.handle(request, response).catch(() => response.destroy());
  });

  constructor(options: FakeModelOptions = {}) {
    this.script = [...(options.script ?? [])];
    this.fallback = options.fallback;
  }

  /** Adds answers to the end of the script. */
  willAnswer(...answers: FakeModelAnswer[]): this {
    this.script.push(...answers);
    return this;
  }

  /** Resolves once `count` requests have arrived in all. */
  requestArrived(count: number): Promise<void> {
    if (this.received >= count) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push({ count, resolve }));
  }

  /** Listens on `port` (0 for any free one) and returns the base URL to give the worker (`…/v1`). */
  async start(port = 0, host = "127.0.0.1"): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(port, host, resolve));
    const address = this.server.address();
    if (address === null || typeof address === "string") throw new Error("the fake model is not on a TCP port");
    return `http://${host}:${address.port}/v1`;
  }

  async stop(): Promise<void> {
    for (const response of this.open) response.destroy();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // The body is the conversation: it is read to the end and never kept or printed (ADR-0014).
    for await (const _chunk of request);
    this.received += 1;
    for (const waiter of this.waiters.filter(({ count }) => this.received >= count)) {
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
    const answer = this.script.shift() ?? this.fallback?.();
    if (!answer) {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "FakeModel: unscripted request", type: "test" } }));
      return;
    }
    if (answer.kind === "status") {
      response.writeHead(answer.status, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: `fake status ${answer.status}`, type: "test", code: null } }));
      return;
    }
    this.open.add(response);
    let closed = false;
    response.on("close", () => {
      this.open.delete(response);
      closed = true;
      if (!response.writableFinished) this.abandoned += 1;
    });
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const send = (event: Record<string, unknown>) => response.write(`data: ${JSON.stringify(event)}\n\n`);
    const item = { id: "msg_fake", type: "message", role: "assistant", status: "in_progress", content: [] };
    send({ type: "response.created", response: { id: "resp_fake", status: "in_progress" } });
    send({ type: "response.output_item.added", output_index: 0, item });
    // A held reply is a silent stream: it has to settle within the worker's RUN_STREAM_IDLE_TIMEOUT_MS (#37).
    await answer.after;
    if (closed) return;
    send({ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: answer.text });
    send({
      type: "response.output_item.done",
      output_index: 0,
      item: { ...item, status: "completed", content: [{ type: "output_text", text: answer.text, annotations: [] }] },
    });
    send({ type: "response.completed", response: { id: "resp_fake", status: "completed", usage: USAGE } });
    response.end();
  }
}
