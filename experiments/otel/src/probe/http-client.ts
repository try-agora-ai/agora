// Sonda: a instrumentação de saída de node:http funciona para as três formas de importar?
// Rode também `http-client-cjs-first.ts`, em que um require("http") acontece antes deste import.

import * as httpNamespace from "node:http";
// Sonda: a instrumentação de saída de node:http funciona para as três formas de importar?
// Rode também `http-client-cjs-first.ts`, em que um require("http") acontece antes deste import.
import http, { createServer, request as namedRequest } from "node:http";
import { trace } from "@opentelemetry/api";
import { getTelemetry } from "../telemetry/sdk.ts";

const seen: Record<string, boolean> = {};
const server = createServer((req, res) => {
  seen[req.url ?? ""] = Boolean(req.headers.traceparent);
  res.end("ok");
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const address = server.address();
const port = typeof address === "object" && address ? address.port : 0;

type Get = (url: string, callback: (res: http.IncomingMessage) => void) => http.ClientRequest;

const call = (label: string, request: Get) =>
  new Promise<void>((done) => {
    request(`http://127.0.0.1:${port}/${label}`, (res) => {
      res.resume();
      res.on("end", done);
    }).end();
  });

await trace.getTracer("probe").startActiveSpan("probe", async (span) => {
  await call("named-import", namedRequest);
  await call("default-import", http.request);
  await call("namespace-import", httpNamespace.request);
  await call("default-import-method-call", (url, callback) => http.request(url, callback));
  await fetch(`http://127.0.0.1:${port}/fetch`);
  span.end();
});
process.stdout.write(
  `${JSON.stringify({ esmHook: process.env.SPIKE_ESM_HOOK ?? "on", cjsRequireFirst: Boolean(process.env.SPIKE_CJS_FIRST), traceparentSeen: seen })}\n`,
);
server.close();
await getTelemetry()?.shutdown();
