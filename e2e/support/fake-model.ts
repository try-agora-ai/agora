import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

// OpenAI's Responses API faked at the network edge for the demo and its end-to-end test (#23): the real run worker,
// with its real agent runtime (pi) and provider SDK, points OPENAI_BASE_URL here. No real model is ever called.

/**
 * A chunk the agent's search gave the model (#250, ADR-0048), as the tool's result carries it, its values unescaped.
 * #319: its Connection and path, `null` when the tag leaves them out.
 */
export type ReadChunk = {
  ref: string;
  title: string;
  source: string;
  connection: string | null;
  path: string | null;
  text: string;
};

/** What the fake answers to one request. */
export type FakeModelAnswer =
  /**
   * The reply, streamed as OpenAI streams it, once `after` settles: the delay is the test's to control. A function
   * writes it from the chunks the agent's search returned in this request, as a model that cites them does (#261).
   */
  | {
      kind: "reply";
      text: string | ((chunks: ReadChunk[]) => string);
      after?: Promise<void>;
      /** #393: stream the draft before holding completion, so Stop must discard actual generated text. */
      streamBeforeHold?: boolean;
      /** #522: with `streamBeforeHold`, the first token waits for this, so the agent is seen thinking, then writing. */
      tokenAfter?: Promise<void>;
    }
  /** Asks to call the tool `name` with `args`, as the model does to search the Library (#261). */
  | { kind: "tool_call"; name: string; args: Record<string, unknown> }
  /** An error status, as a provider that is down answers (503) or one that refuses the request (401). */
  | { kind: "status"; status: number };

// The tool gateway escapes `&` and `"` in a value and leaves `>` as it is: a value ends only at its closing quote, so
// the tag is read attribute by attribute, never up to the first `>` (a path "Sales > Enterprise" holds one).
const CHUNK = /<chunk((?:\s+[a-z]+="[^"]*")*)>\n([\s\S]*?)\n<\/chunk>/g;
const ATTRIBUTE = /([a-z]+)="([^"]*)"/g;

const unquoted = (value: string) => value.replaceAll("&quot;", '"').replaceAll("&amp;", "&");

function chunkOf(attributes: string, text: string): ReadChunk {
  const read = new Map([...attributes.matchAll(ATTRIBUTE)].map(([, name = "", value = ""]) => [name, unquoted(value)]));
  return {
    ref: read.get("ref") ?? "",
    title: read.get("title") ?? "",
    source: read.get("source") ?? "",
    connection: read.get("connection") ?? null,
    path: read.get("path") ?? null,
    text,
  };
}

/** The chunks in the results of the tools a request carries back to the model: its `function_call_output` items. */
function chunksOf(body: unknown): ReadChunk[] {
  const input = typeof body === "object" && body !== null && "input" in body ? body.input : undefined;
  if (!Array.isArray(input)) return [];
  const outputs = input.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null || !("type" in item) || item.type !== "function_call_output")
      return [];
    const output = "output" in item ? item.output : undefined;
    if (typeof output === "string") return [output];
    // An output in parts: the text of each.
    return Array.isArray(output) ? output.map((part: unknown) => JSON.stringify(part)) : [];
  });
  return outputs.flatMap((output) =>
    [...output.matchAll(CHUNK)].map(([, attributes = "", text = ""]) => chunkOf(attributes, text)),
  );
}

type FakeModelOptions = {
  /** Answers each request in turn; once they run out, `fallback` answers, and without one the request gets a 500. */
  script?: FakeModelAnswer[];
  fallback?: () => FakeModelAnswer;
};

type ScriptedTurn = FakeModelAnswer | ((body: unknown) => FakeModelAnswer);

/** The Output Checker's verdict (#302): "unsupported" is what the audit panel shows as "Flagged". */
type OutputCheckVerdict = "supported" | "unsupported";

/** The reply the Output Checker sends to score, or `undefined` for any other request: it asks for its own format. */
function replyToCheck(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const format = "text" in body && typeof body.text === "object" && body.text !== null ? body.text : undefined;
  const named = format && "format" in format && typeof format.format === "object" ? format.format : undefined;
  if (!named || !("name" in named) || named.name !== "output_check") return undefined;
  const input = "input" in body && typeof body.input === "string" ? JSON.parse(body.input) : {};
  return typeof input.reply === "string" ? input.reply : "";
}

/**
 * What the turn's judge (#1328) is asked: the agents present and the last lines, the one to judge last. It calls the same
 * provider as the agents, so the fake answers it apart from the script.
 */
export type TurnJudgeAsk = {
  agents: Array<{ name: string; description: string }>;
  people: string[];
  lines: Array<{ speaker: string; text: string }>;
  mustAnswer: boolean;
};

/** The judge's answer: the agents, by name, that answer the line, and why; no agent keeps them all silent. */
export type TurnJudgeAnswer = {
  agents: string[];
  reason:
    | "to_an_agent"
    | "to_the_group"
    | "agent_expertise"
    | "between_people"
    | "acknowledgement"
    | "already_answered";
};

/**
 * #1343: by default the judge says every line no agent was named in is between the people, and every agent keeps
 * out. The journeys were written when only a mention called an agent; a journey about the natural conversation scripts
 * the judge with `willJudge`.
 */
const BETWEEN_PEOPLE = (): TurnJudgeAnswer => ({ agents: [], reason: "between_people" });

/** The name of the structured output a request asks for (`text.format.name`), or `undefined` for a free reply. */
function formatOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("text" in body)) return undefined;
  const text = body.text;
  if (typeof text !== "object" || text === null || !("format" in text)) return undefined;
  const format = text.format;
  if (typeof format !== "object" || format === null || !("name" in format)) return undefined;
  return typeof format.name === "string" ? format.name : undefined;
}

/** The judge's question, read from the input the adapter sends as JSON. */
function judgeAskOf(body: unknown): TurnJudgeAsk {
  const raw = typeof body === "object" && body !== null && "input" in body ? body.input : undefined;
  const input = typeof raw === "string" ? JSON.parse(raw) : {};
  return {
    agents: Array.isArray(input.agents) ? input.agents : [],
    people: Array.isArray(input.people) ? input.people : [],
    lines: Array.isArray(input.lines) ? input.lines : [],
    mustAnswer: input.must_answer === true,
  };
}

/** A structured output answered whole, as the Responses API answers one not streamed: the adapters read it so. */
function answerWhole(response: ServerResponse, answer: unknown) {
  const text = JSON.stringify(answer);
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text, annotations: [] }] }] }),
  );
}

/** The usage each reply reports, so a run has a cost to show (#22). */
const USAGE = { input_tokens: 420, input_tokens_details: { cached_tokens: 0 }, output_tokens: 60, total_tokens: 480 };

export class FakeModel {
  /**
   * How many requests arrived, answered or not, but the turn judge's: what the journeys count is the agents' calls
   * (and the Output Checker's), as before #1328.
   */
  received = 0;
  /** #1343: how many times the turn's judge was asked, apart from `received`. */
  judged = 0;
  /** Requests whose connection the client closed before the answer ended: a worker that stopped mid-reply. */
  abandoned = 0;
  /** Replies whose text delta has reached the stream, including held drafts. */
  streamed = 0;
  private readonly script: ScriptedTurn[];
  private readonly fallback: (() => FakeModelAnswer) | undefined;
  private verdict: ((reply: string) => OutputCheckVerdict) | undefined;
  private judge: (ask: TurnJudgeAsk) => TurnJudgeAnswer = BETWEEN_PEOPLE;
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
  willAnswer(...answers: ScriptedTurn[]): this {
    this.script.push(...answers);
    return this;
  }

  /**
   * How the fake answers the Output Checker (#302), which calls the same provider as the agents: with the verdict
   * `verdict` gives the reply it scores, apart from the script (#312). Without it, a check gets a 500.
   */
  willCheck(verdict: (reply: string) => OutputCheckVerdict): this {
    this.verdict = verdict;
    return this;
  }

  /**
   * How the fake answers the turn's judge (#1328), which calls the same provider as the agents: with the agents `judge`
   * names for the line, apart from the script. Without it, every line is between the people (#1343).
   */
  willJudge(judge: (ask: TurnJudgeAsk) => TurnJudgeAnswer): this {
    this.judge = judge;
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
    // The body is the conversation: it is read to the end and never kept or printed (ADR-0014). Only a reply written
    // from the chunks reads it, for them.
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(Buffer.from(part));
    const body = JSON.parse(Buffer.concat(parts).toString("utf8") || "{}");
    const format = formatOf(body);
    if (format === "turn_judgement") {
      // #1343: never a turn of the script, nor a request the journeys count. Answered at once: a held judge would
      // only time out.
      this.judged += 1;
      const ask = judgeAskOf(body);
      const { agents, reason } = this.judge(ask);
      const names = ask.agents.map((agent) => agent.name);
      const indexes = agents.map((name) => names.indexOf(name)).filter((index) => index >= 0);
      answerWhole(response, { reason, respond: indexes.length > 0, agents: indexes });
      return;
    }
    this.received += 1;
    for (const waiter of this.waiters.filter(({ count }) => this.received >= count)) {
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
    const checked = replyToCheck(body);
    if (checked !== undefined) {
      if (!this.verdict) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "FakeModel: unscripted check", type: "test" } }));
        return;
      }
      const verdict = this.verdict(checked);
      answerWhole(response, { verdict, score: verdict === "supported" ? 0.9 : 0.2 });
      return;
    }
    if (format !== undefined) {
      // #1343: a structured output of another adapter is never a turn of the agents' script: taking one moved every
      // later reply of the journey. It fails as an unscripted request does, and the adapter answers its own failure.
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: `FakeModel: unscripted ${format}`, type: "test" } }));
      return;
    }
    const turn = this.script.shift() ?? this.fallback?.();
    const answer = typeof turn === "function" ? turn(body) : turn;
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
    if (answer.kind === "tool_call") {
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const send = (event: Record<string, unknown>) => response.write(`data: ${JSON.stringify(event)}\n\n`);
      const call = { id: "fc_fake", type: "function_call", call_id: `call_${this.received}`, name: answer.name };
      send({ type: "response.created", response: { id: "resp_fake", status: "in_progress" } });
      send({
        type: "response.output_item.added",
        output_index: 0,
        item: { ...call, arguments: "", status: "in_progress" },
      });
      const args = JSON.stringify(answer.args);
      send({
        type: "response.output_item.done",
        output_index: 0,
        item: { ...call, arguments: args, status: "completed" },
      });
      send({ type: "response.completed", response: { id: "resp_fake", status: "completed", usage: USAGE } });
      response.end();
      return;
    }
    const text = typeof answer.text === "string" ? answer.text : answer.text(chunksOf(body));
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
    const delta = () => {
      send({ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text });
      this.streamed++;
    };
    if (answer.streamBeforeHold) {
      await answer.tokenAfter;
      if (closed) return;
      delta();
    }
    // A silent held reply has to settle within the worker's RUN_STREAM_IDLE_TIMEOUT_MS (#37).
    await answer.after;
    if (closed) return;
    if (!answer.streamBeforeHold) delta();
    send({
      type: "response.output_item.done",
      output_index: 0,
      item: { ...item, status: "completed", content: [{ type: "output_text", text, annotations: [] }] },
    });
    send({ type: "response.completed", response: { id: "resp_fake", status: "completed", usage: USAGE } });
    response.end();
  }
}
