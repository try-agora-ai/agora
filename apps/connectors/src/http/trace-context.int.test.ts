import { toPublicId } from "@agora/contracts";
import { createJsonLogger } from "@agora/domain/logger";
import { exportLog, shutdownTelemetry, startTelemetry, traceFields } from "@agora/telemetry";
import { forgetTelemetry, startOtlpReceiver } from "@agora/telemetry/testing";
import { expect, it, vi } from "vitest";
import { closeDb } from "../db/db.ts";
import { testDb, testDeps } from "../testing/deps.ts";
import { FakeUpsertLauncher } from "../testing/fake-launcher.ts";
import { createApp } from "./app.ts";

// #360: the telemetry as `instrument.ts` starts it, exporting to a fake OTLP receiver.

const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
// SpanKind in OTLP: 2 is SERVER.
const SERVER = 2;

// fails if: a caller's `tracestate`, `traceparent` or `baggage` reaches an exported span or log, raw or decoded, or a
// log line, or the request goes on in the caller's trace (#360, ADR-0014)
it("a request's tracestate, traceparent and baggage reach neither the telemetry nor the log lines", async () => {
  const receiver = await startOtlpReceiver();
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", receiver.endpoint);
  startTelemetry({ serviceName: "agora-connectors-test" });
  const db = testDb();
  const lines: string[] = [];
  const deps = {
    ...testDeps({
      db,
      // Never reached: the route reads the queue's table only.
      bucket: {
        region: "us-east-1",
        bucket: "unused",
        accessKeyId: "unused",
        secretAccessKey: "unused",
        forcePathStyle: true,
      },
      coreUrl: "http://127.0.0.1:9",
      launcher: new FakeUpsertLauncher(),
    }),
    // As main.ts makes it: each line tied to its trace, and exported.
    logger: createJsonLogger({ write: (line) => lines.push(line), context: traceFields, forward: exportLog }),
  };
  const caller = "0af7651916cd43dd8448eb211c80319c";

  const response = await createApp(deps, { apiToken: API_TOKEN }).request(
    `/v1/upserts/latest?workspace_id=${toPublicId("workspace", "0199e5c2-0000-7000-8000-0000000000a1")}` +
      "&data_source_id=datasource_0199e5c2-0000-7000-8000-0000000000b1&document_id=page",
    {
      headers: {
        authorization: `Bearer ${API_TOKEN}`,
        traceparent: `00-${caller}-b7ad6b7169203331-01`,
        tracestate: "broken=zzcanary-tracestate,=",
        baggage: "user.email=zzcanary-baggage",
      },
    },
  );
  await closeDb(db);
  await shutdownTelemetry(5_000);
  forgetTelemetry();
  vi.unstubAllEnvs();
  await receiver.close();

  expect(response.status).toBe(404);
  const server = receiver.spans.filter((span) => span.kind === SERVER);
  expect(server.map((span) => span.name)).toEqual(["GET /v1/upserts/latest"]);
  expect(server[0]?.traceId).not.toBe(caller);
  expect(server[0]?.parentSpanId).toBe("");
  expect(receiver.logs.map((log) => log.body)).toContain("request completed");
  const everything = [...receiver.raw.map((request) => request.body.toString("latin1")), ...lines].join("\n");
  expect(everything).not.toContain("zzcanary");
  expect(everything).not.toContain(caller);
});
