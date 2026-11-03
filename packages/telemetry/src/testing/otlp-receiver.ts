import { once } from "node:events";
import { createServer } from "node:http";
import { context, metrics, propagation, trace } from "@opentelemetry/api";
import { logs } from "@opentelemetry/api-logs";

/**
 * A fake OTLP/HTTP receiver: it answers 200 to every export and keeps what it got, decoded from protobuf (the
 * encoding Grafana Cloud asks for). Only the fields the tests read are decoded; the raw bodies are kept too, so a
 * search for private content also covers what was not decoded.
 */

type Field = { number: number; varint?: bigint; bytes?: Uint8Array };

/** The fields of one protobuf message, in order. 32-bit values are skipped: no field read here uses them. */
function fieldsOf(message: Uint8Array): Field[] {
  const fields: Field[] = [];
  let at = 0;
  const varint = (): bigint => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = message[at++];
      if (byte === undefined) throw new Error("truncated protobuf");
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
  };
  while (at < message.length) {
    const key = varint();
    const number = Number(key >> 3n);
    const wireType = Number(key & 7n);
    if (wireType === 0) fields.push({ number, varint: varint() });
    else if (wireType === 1) {
      fields.push({ number, bytes: message.subarray(at, at + 8) });
      at += 8;
    } else if (wireType === 5) at += 4;
    else if (wireType === 2) {
      const length = Number(varint());
      fields.push({ number, bytes: message.subarray(at, at + length) });
      at += length;
    } else throw new Error(`unsupported protobuf wire type ${wireType}`);
  }
  return fields;
}

const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const hex = (bytes: Uint8Array | undefined) => Buffer.from(bytes ?? []).toString("hex");
const all = (fields: Field[], number: number) => fields.filter((field) => field.number === number);
const one = (fields: Field[], number: number) => all(fields, number)[0];
const fixed64 = (bytes: Uint8Array | undefined) => (bytes === undefined ? 0n : Buffer.from(bytes).readBigUInt64LE());

/** AnyValue: string 1, bool 2, int 3, double 4; anything else is reported by its kind. */
function anyValue(bytes: Uint8Array | undefined): unknown {
  const field = fieldsOf(bytes ?? new Uint8Array())[0];
  if (field === undefined) return undefined;
  if (field.number === 1) return text(field.bytes);
  if (field.number === 2) return field.varint === 1n;
  if (field.number === 3) return Number(field.varint);
  if (field.number === 4 && field.bytes !== undefined) return Buffer.from(field.bytes).readDoubleLE();
  return `<${field.number}>`;
}

/** Repeated KeyValue (key 1, value 2) as an object. */
function attributes(fields: Field[], number: number): Record<string, unknown> {
  return Object.fromEntries(
    all(fields, number).map((kv) => {
      const pair = fieldsOf(kv.bytes ?? new Uint8Array());
      return [text(one(pair, 1)?.bytes), anyValue(one(pair, 2)?.bytes)];
    }),
  );
}

export type ReceivedSpan = {
  service: unknown;
  traceId: string;
  spanId: string;
  parentSpanId: string;
  name: string;
  kind: number;
  durationNanos: number;
  attributes: Record<string, unknown>;
  events: Array<{ name: string; attributes: Record<string, unknown> }>;
  status: { message: string; code: number };
};

export type ReceivedLog = {
  service: unknown;
  traceId: string;
  spanId: string;
  severity: string;
  body: unknown;
  attributes: Record<string, unknown>;
};

/** Export*ServiceRequest → resource (1) and scope (2) → scope (1) and items (2), with the service name of each. */
function itemsOf(body: Uint8Array): Array<{ service: unknown; item: Field[] }> {
  return all(fieldsOf(body), 1).flatMap((resourceLevel) => {
    const resourceFields = fieldsOf(resourceLevel.bytes ?? new Uint8Array());
    const resource = fieldsOf(one(resourceFields, 1)?.bytes ?? new Uint8Array());
    const service = attributes(resource, 1)["service.name"];
    return all(resourceFields, 2).flatMap((scope) =>
      all(fieldsOf(scope.bytes ?? new Uint8Array()), 2).map((item) => ({
        service,
        item: fieldsOf(item.bytes ?? new Uint8Array()),
      })),
    );
  });
}

function decodeSpans(body: Uint8Array): ReceivedSpan[] {
  return itemsOf(body).map(({ service, item }) => {
    const status = fieldsOf(one(item, 15)?.bytes ?? new Uint8Array());
    return {
      service,
      traceId: hex(one(item, 1)?.bytes),
      spanId: hex(one(item, 2)?.bytes),
      parentSpanId: hex(one(item, 4)?.bytes),
      name: text(one(item, 5)?.bytes),
      kind: Number(one(item, 6)?.varint ?? 0n),
      durationNanos: Number(fixed64(one(item, 8)?.bytes) - fixed64(one(item, 7)?.bytes)),
      attributes: attributes(item, 9),
      events: all(item, 11).map((event) => {
        const eventFields = fieldsOf(event.bytes ?? new Uint8Array());
        return { name: text(one(eventFields, 2)?.bytes), attributes: attributes(eventFields, 3) };
      }),
      status: { message: text(one(status, 2)?.bytes), code: Number(one(status, 3)?.varint ?? 0n) },
    };
  });
}

function decodeLogs(body: Uint8Array): ReceivedLog[] {
  return itemsOf(body).map(({ service, item }) => ({
    service,
    traceId: hex(one(item, 9)?.bytes),
    spanId: hex(one(item, 10)?.bytes),
    severity: text(one(item, 3)?.bytes),
    body: anyValue(one(item, 5)?.bytes),
    attributes: attributes(item, 6),
  }));
}

/** Listens on `port`, or on any free port; a service started before the receiver is told the port in advance. */
export async function startOtlpReceiver(options: { port?: number } = {}) {
  const spans: ReceivedSpan[] = [];
  const logs: ReceivedLog[] = [];
  const raw: Array<{ path: string; headers: Record<string, unknown>; body: Buffer }> = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    raw.push({ path: request.url ?? "", headers: request.headers, body });
    if (request.url === "/v1/traces") spans.push(...decodeSpans(body));
    if (request.url === "/v1/logs") logs.push(...decodeLogs(body));
    response.writeHead(200, { "content-type": "application/x-protobuf" }).end();
  });
  server.listen(options.port ?? 0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the receiver is not on a TCP port");
  return {
    endpoint: `http://127.0.0.1:${address.port}`,
    spans,
    logs,
    raw,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * #819: after `shutdownTelemetry` in a test, so the next `startTelemetry` of this process counts: OpenTelemetry's globals
 * take a provider only once, and the later file's spans and logs would go to the receiver this one closed.
 */
export function forgetTelemetry(): void {
  for (const api of [trace, context, propagation, metrics, logs]) api.disable();
  globalThis.agoraTelemetry = undefined;
}
