import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { observeRootReads, safeRootBody } from "./root-diagnostics.ts";

// fails if: the diagnostic loses the failed response, its trace, or the correlated service logs
test("a failed roots reading retains its response and correlated API and Connectors logs", async () => {
  const server = createServer((request, response) => {
    if (!request.url?.endsWith("/roots")) return response.end("<html></html>");
    response.writeHead(503, { "content-type": "application/json", "x-request-id": "failed-read" });
    response.end(JSON.stringify({ status: 503, code: "source_unavailable", requestId: "failed-read" }));
  });
  // #1138: the browser and the server are closed whatever fails first, so a failed launch or bind ends the test
  // instead of holding the file's process open until the job times out.
  const browser = await chromium.launch();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const context = await browser.newContext();
    const readings = observeRootReads(context);
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.evaluate(async () => {
      await fetch("/api/library/connections/connection_test/roots");
    });
    const api = [
      {
        msg: "request completed",
        requestId: "failed-read",
        trace_id: "a".repeat(32),
        status: 503,
        authorization: "secret-canary",
        text: "room-message-canary",
        errorName: "TypeError",
        errorCode: "ECONNRESET",
        stack: "    at readRoots (source.ts:1:1)",
      },
      {
        msg: "request completed",
        requestId: "other-read",
        path: "/library/connections/:connectionId/roots",
        trace_id: "b".repeat(32),
        status: 200,
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n");
    const connectors = [
      {
        msg: "request completed",
        root_trace_id: "a".repeat(32),
        trace_id: "c".repeat(32),
        status: 503,
        body: "room-message-canary",
        token: "secret-canary",
      },
      { msg: "request completed", root_trace_id: "b".repeat(32), trace_id: "d".repeat(32), status: 200 },
      {
        msg: "notion roots read failed",
        connectionId: "connection_test",
        readId: "roots-read",
        code: "vault_unavailable",
      },
      { msg: "notion roots read attempt failed", readId: "roots-read", code: "vault_unavailable" },
      { msg: "notion source unavailable", connectionId: "connection_test", code: "vault_unavailable" },
      {
        msg: "notion roots read failed",
        connectionId: "connection_other",
        readId: "other-roots",
        code: "vault_unavailable",
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n");
    const report = await readings.report(api, connectors);
    assert.deepEqual(report, {
      responses: [
        {
          status: 503,
          requestId: "failed-read",
          body: { status: 503, code: "source_unavailable", requestId: "failed-read" },
          traceId: "a".repeat(32),
        },
      ],
      api: [
        {
          msg: "request completed",
          requestId: "failed-read",
          trace_id: "a".repeat(32),
          status: 503,
          errorName: "TypeError",
          errorCode: "ECONNRESET",
          stack: "    at readRoots (source.ts:1:1)",
        },
      ],
      connectors: [
        { msg: "request completed", root_trace_id: "a".repeat(32), trace_id: "c".repeat(32), status: 503 },
        {
          msg: "notion roots read failed",
          connectionId: "connection_test",
          readId: "roots-read",
          code: "vault_unavailable",
        },
        { msg: "notion roots read attempt failed", readId: "roots-read", code: "vault_unavailable" },
        { msg: "notion source unavailable", connectionId: "connection_test", code: "vault_unavailable" },
      ],
    });
  } finally {
    await browser.close();
    if (server.listening) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
});

// fails if: root titles, unexpected response fields, or private error details enter an attachment
test("root response bodies retain diagnostic state without private strings", () => {
  assert.deepEqual(
    safeRootBody({
      roots: [{ id: "notion-page", kind: "page", title: "private-canary", selected: false, token: "secret-canary" }],
      reading: true,
      readAt: null,
      detail: "private-canary",
      authorization: "secret-canary",
    }),
    { roots: [{ kind: "page", selected: false }], reading: true, readAt: null },
  );
  assert.deepEqual(
    safeRootBody({
      code: "source_unavailable",
      status: 503,
      requestId: "failed-read",
      title: "private-canary",
      detail: "secret-canary",
    }),
    { code: "source_unavailable", status: 503, requestId: "failed-read" },
  );
  assert.deepEqual(safeRootBody("secret-canary"), { unavailable: true });
});

// fails if: a canceled browser reading hides the 500 still recorded by the API
test("an aborted roots response retains transport failure and the server trace", async () => {
  const server = createServer((request, response) => {
    if (request.url?.endsWith("/roots")) {
      request.socket.destroy();
      return;
    }
    response.end("<html></html>");
  });
  // #1138: the browser and the server are closed whatever fails first, so a failed launch or bind ends the test
  // instead of holding the file's process open until the job times out.
  const browser = await chromium.launch();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const context = await browser.newContext();
    const readings = observeRootReads(context);
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.evaluate(async () => {
      await fetch("/api/library/connections/connection_test/roots").catch(() => undefined);
    });
    const report = await readings.report(
      JSON.stringify({
        msg: "request completed",
        requestId: "abandoned",
        path: "/library/connections/:connectionId/roots",
        status: 500,
        trace_id: "e".repeat(32),
      }),
      "",
    );
    assert.deepEqual(report, {
      responses: [
        { status: null, requestId: null, body: { unavailable: true }, traceId: null, failure: "request_failed" },
      ],
      api: [
        {
          msg: "request completed",
          requestId: "abandoned",
          path: "/library/connections/:connectionId/roots",
          status: 500,
          trace_id: "e".repeat(32),
        },
      ],
      connectors: [],
    });
  } finally {
    await browser.close();
    if (server.listening) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
});
