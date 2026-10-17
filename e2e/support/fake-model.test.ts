import assert from "node:assert/strict";
import { request } from "node:http";
import { test } from "node:test";
import { answers, freePort, startService, stopService, waitUntil } from "./processes.ts";

// fails if: a request the client drops before its body ends rejects inside the fake model and nobody handles it,
// which stops `bun run demo:model` with exit code 1 (review of #236)
test("the demo model keeps answering after a client drops a request before its body ends", async () => {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  const model = startService("demo model", ".", ["e2e/demo-model.ts"], {
    DEMO_MODEL_PORT: String(port),
    DEMO_MODEL_DELAY_MS: "0",
  });
  try {
    await waitUntil(model, answers(baseUrl), 10_000);
    const dropped = request(`${baseUrl}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "1000" },
    });
    const dropErrors: Error[] = []; // the client's own reset when it drops the request
    dropped.on("error", (error) => dropErrors.push(error));
    dropped.write('{"model":');
    await new Promise<void>((resolve) => dropped.once("socket", (socket) => socket.once("connect", resolve)));
    dropped.destroy();

    const next = await fetch(`${baseUrl}/responses`, { method: "POST", body: "{}" }).then(
      (response) => response.status,
      () => "unreachable",
    );

    assert.equal(next, 200);
    assert.equal(model.process.exitCode, null);
  } finally {
    await stopService(model);
  }
});
