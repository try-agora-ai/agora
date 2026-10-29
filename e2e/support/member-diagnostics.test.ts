import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener, type ServerResponse } from "node:http";
import { after, before, type TestContext, test } from "node:test";
import { type Browser, chromium } from "@playwright/test";
import { observeMemberAdds, withMemberAddDiagnostics } from "./member-diagnostics.ts";

const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const REQUEST = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
let browser: Browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
});

async function fixture(t: TestContext, handler: RequestListener) {
  const server = createServer((request, response) => {
    if (request.method === "POST") handler(request, response);
    else response.end("<html></html>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const page = await browser.newPage();
  t.after(async () => {
    await page.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await page.goto(`http://127.0.0.1:${address.port}`);
  return page;
}

// fails if: a successful add cannot be distinguished from a pending POST, or diagnostics disclose response content
test("a completed member add keeps its status, event and correlated API metadata only", async (t) => {
  const page = await fixture(t, (request, response) => {
    request.resume();
    response.writeHead(201, { "content-type": "application/json", "x-request-id": REQUEST });
    response.end(
      JSON.stringify({ type: "member.added", seq: 7, payload: { name: "private name" }, token: "private token" }),
    );
  });
  const observer = observeMemberAdds(page, ROOM);
  await page.evaluate(async (room) => {
    await fetch(`/api/rooms/${room}/members`, { method: "POST" }).then((response) => response.json());
  }, ROOM);
  const report = await observer.report(
    JSON.stringify({ requestId: "another-request", method: "POST", secret: "private unrelated log" }) +
      "\n" +
      JSON.stringify({
        requestId: REQUEST,
        msg: "request completed",
        method: "POST",
        path: "/rooms/:roomId/members",
        status: 201,
        durationMs: 12,
        secret: "private log",
      }),
  );
  assert.deepEqual(report.requests, [
    { state: "finished", status: 201, requestId: REQUEST, body: { type: "member.added", seq: 7 } },
  ]);
  assert.deepEqual(report.dialog, {
    open: false,
    submitting: false,
    hasError: false,
    selected: 0,
    submitDisabled: null,
  });
  assert.deepEqual(report.api, [
    { requestId: REQUEST, method: "POST", path: "/rooms/:roomId/members", status: 201, durationMs: 12 },
  ]);
  assert.equal(JSON.stringify(report).includes("private"), false);
  observer.dispose();
});

// fails if: a refused add loses its problem code or includes names, problem details or cookies in the attachment
test("an HTTP failure retains the closed problem code without free-form text", async (t) => {
  const page = await fixture(t, (request, response) => {
    request.resume();
    response.writeHead(503, {
      "content-type": "application/json",
      "x-request-id": REQUEST,
      "set-cookie": "private-cookie",
    });
    response.end(
      JSON.stringify({
        code: "internal_error",
        detail: "private detail",
        title: "private title",
        collections: [{ name: "private collection" }],
      }),
    );
  });
  const observer = observeMemberAdds(page, ROOM);
  await page.evaluate(async (room) => {
    await fetch(`/api/rooms/${room}/members`, { method: "POST" }).then((response) => response.json());
  }, ROOM);
  const report = await observer.report("");
  assert.deepEqual(report.requests, [
    { state: "finished", status: 503, requestId: REQUEST, body: { code: "internal_error" } },
  ]);
  assert.equal(JSON.stringify(report).includes("private"), false);
  observer.dispose();
});

// fails if: reporting waits for a held response body or mistakes a cancelled POST for one still in flight
test("a held add reports pending before and after headers, then records cancellation", async (t) => {
  const received = Promise.withResolvers<ServerResponse>();
  const page = await fixture(t, (request, response) => {
    request.resume();
    received.resolve(response);
  });
  await page.setContent(
    '<div role="dialog" aria-label="Add people"><input type="checkbox" checked><p role="status">private progress</p><button disabled>Add 1 member</button></div>',
  );
  const observer = observeMemberAdds(page, ROOM);
  const reportWhileHeld = async () => {
    let watchdog: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        observer.report(""),
        new Promise<never>((_resolve, reject) => {
          watchdog = setTimeout(
            () => reject(new assert.AssertionError({ message: "Diagnostics waited for an unfinished body" })),
            5_000,
          );
        }),
      ]);
    } finally {
      clearTimeout(watchdog);
    }
  };
  await page.evaluate((room) => {
    const controller = new AbortController();
    Object.defineProperty(window, "cancelMemberAdd", { value: () => controller.abort() });
    void fetch(`/api/rooms/${room}/members`, { method: "POST", signal: controller.signal }).catch(() => undefined);
  }, ROOM);
  const response = await received.promise;
  assert.deepEqual((await reportWhileHeld()).dialog, {
    open: true,
    submitting: true,
    hasError: false,
    selected: 1,
    submitDisabled: true,
  });
  assert.deepEqual((await reportWhileHeld()).requests, [
    { state: "pending", status: null, requestId: null, body: { unavailable: true } },
  ]);
  const headers = page.waitForEvent("response", (answer) => answer.request().method() === "POST");
  response.writeHead(201, { "content-type": "application/json", "x-request-id": REQUEST });
  response.flushHeaders();
  await headers;
  assert.deepEqual((await reportWhileHeld()).requests, [
    { state: "pending", status: 201, requestId: REQUEST, body: { unavailable: true } },
  ]);
  const cancelled = page.waitForEvent("requestfailed", (request) => request.method() === "POST");
  await page.evaluate(() => Reflect.get(window, "cancelMemberAdd")());
  await cancelled;
  assert.deepEqual((await reportWhileHeld()).requests, [
    { state: "request_failed", status: 201, requestId: REQUEST, body: { unavailable: true } },
  ]);
  observer.dispose();
});

// fails if: no POST is indistinguishable from a stuck submission, or the observer keeps listening after disposal
test("an unsent add records dialog state without its text and ignores unrelated requests", async (t) => {
  const page = await fixture(t, (request, response) => {
    request.resume();
    response.end("{}");
  });
  const observer = observeMemberAdds(page, ROOM);
  await page.setContent(`<div role="dialog" aria-label="Add people">
    <input type="checkbox" checked aria-label="private name">
    <p role="alert">private error</p><button>Add 1 member</button></div>`);
  await page.evaluate(async (room) => {
    await fetch(`/api/rooms/${room}/members`);
    await fetch("/api/rooms/another-room/members", { method: "POST" });
  }, ROOM);
  const report = await observer.report("");
  assert.deepEqual(report.requests, []);
  assert.deepEqual(report.dialog, {
    open: true,
    submitting: false,
    hasError: true,
    selected: 1,
    submitDisabled: false,
  });
  assert.equal(JSON.stringify(report).includes("private"), false);
  observer.dispose();
  await page.evaluate(async (room) => {
    await fetch(`/api/rooms/${room}/members`, { method: "POST" });
  }, ROOM);
  assert.deepEqual((await observer.report("")).requests, []);
});

// fails if: the failing action loses its attachment or original assertion, or leaves observers attached
test("a failed close attaches the member diagnosis and preserves the assertion", async (t) => {
  const page = await fixture(t, (request, response) => {
    request.resume();
    response.writeHead(503, { "content-type": "application/json" });
    response.end('{"code":"internal_error"}');
  });
  await page.setContent('<div role="dialog" aria-label="Add people"><p role="alert">private error</p></div>');
  const attachments: unknown[] = [];
  const listeners = Reflect.get(page, "listenerCount").call(page, "request");
  await assert.rejects(
    withMemberAddDiagnostics(
      page,
      ROOM,
      async () => {
        await page.evaluate(async (room) => {
          await fetch(`/api/rooms/${room}/members`, { method: "POST" }).then((response) => response.text());
        }, ROOM);
        assert.equal(await page.getByRole("dialog", { name: "Add people" }).count(), 0);
      },
      async () => "",
      async (report) => {
        attachments.push(report);
      },
    ),
    { name: "AssertionError", actual: 1, expected: 0 },
  );
  assert.deepEqual(attachments, [
    {
      dialog: { open: true, submitting: false, hasError: true, selected: 0, submitDisabled: null },
      requests: [{ state: "finished", status: 503, requestId: null, body: { code: "internal_error" } }],
      api: [],
    },
  ]);
  assert.equal(Reflect.get(page, "listenerCount").call(page, "request"), listeners);
});

// fails if: malformed bodies stall the report, or untrusted codes and request ids leak as metadata
for (const [body, expected] of [
  ["not JSON", { unavailable: true }],
  ['{"code":"private-code","detail":"private text"}', {}],
  ['{"type":"member.added","seq":"private seq"}', {}],
] as const) {
  test(`an unusable response is diagnosed without its content (${body})`, async (t) => {
    const page = await fixture(t, (request, response) => {
      request.resume();
      response.writeHead(500, { "x-request-id": "private-header" });
      response.end(body);
    });
    const observer = observeMemberAdds(page, ROOM);
    await page.evaluate(async (room) => {
      await fetch(`/api/rooms/${room}/members`, { method: "POST" }).then((response) => response.text());
    }, ROOM);
    const report = await observer.report("not JSON\nnull\n{}");
    assert.deepEqual(report.requests, [{ state: "finished", status: 500, requestId: null, body: expected }]);
    assert.equal(JSON.stringify(report).includes("private"), false);
    observer.dispose();
  });
}

// fails if: diagnostics run on success, replace the original assertion on capture failure, or leak observers
test("success stays silent and a diagnostic failure preserves the action's error", async (t) => {
  const page = await fixture(t, (request, response) => {
    request.resume();
    response.end();
  });
  const listeners = Reflect.get(page, "listenerCount").call(page, "request");
  let captures = 0;
  const capture = async () => {
    captures++;
  };
  await withMemberAddDiagnostics(
    page,
    ROOM,
    async () => undefined,
    async () => "",
    capture,
  );
  assert.equal(captures, 0);
  const original = new Error("original action failure");
  await assert.rejects(
    withMemberAddDiagnostics(
      page,
      ROOM,
      async () => {
        throw original;
      },
      async () => {
        throw new Error("log unavailable");
      },
      capture,
    ),
    (error) => error === original,
  );
  assert.equal(captures, 0);
  assert.equal(Reflect.get(page, "listenerCount").call(page, "request"), listeners);
});
