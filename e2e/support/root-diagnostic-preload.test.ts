import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { startOtlpReceiver } from "@agora/telemetry/testing";
import { startService, stopService } from "./processes.ts";

// fails if: the e2e-only bridge drops the API trace or mixes concurrent Connectors requests
test("the diagnostic preload correlates concurrent roots calls without propagating product traces", async () => {
  const receiver = await startOtlpReceiver();
  const child = startService(
    "diagnostic-probe",
    "./",
    [
      "--import",
      "./e2e/support/root-diagnostic-preload.ts",
      "--input-type=module",
      "-e",
      `
    import { createServer } from 'node:http';
    import { startTelemetry, traceRequest, traceFields, shutdownTelemetry } from '@agora/telemetry';
    import { createJsonLogger } from '@agora/domain/logger';
    startTelemetry({serviceName:'probe'});
    const logger=createJsonLogger({context:traceFields});
    const bothReceived=Promise.withResolvers();let received=0;
    const server=createServer((req,res)=>void traceRequest('GET',async()=>{
      if(++received===2)bothReceived.resolve();await bothReceived.promise;
      logger.info('request completed',{status:200});res.end('{}');
    },()=>({route:'/v1/connectors/roots',status:200})));
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const port=server.address().port;
    await Promise.all(['slow','fast'].map(key=>traceRequest('GET',async()=>{
      logger.info('api roots probe',{method:key});
      await fetch('http://127.0.0.1:'+port+'/v1/connectors/roots?'+key);
    },()=>({route:'/library/connections/:connectionId/roots',status:200}))));
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    await shutdownTelemetry(3000);
  `,
    ],
    { OTEL_EXPORTER_OTLP_ENDPOINT: receiver.endpoint },
  );
  try {
    const [code] = await once(child.process, "exit");
    assert.equal(code, 0, child.output());
    const lines = child
      .output()
      .trim()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line));
    const api = lines.filter((line) => line.msg === "api roots probe");
    const connectors = lines.filter((line) => line.msg === "request completed");
    assert.equal(api.length, 2);
    assert.equal(connectors.length, 2);
    assert.deepEqual(new Set(connectors.map((line) => line.root_trace_id)), new Set(api.map((line) => line.trace_id)));
    assert.equal(
      connectors.every((line) => line.trace_id !== line.root_trace_id),
      true,
    );
  } finally {
    await stopService(child);
    await receiver.close();
  }
});
