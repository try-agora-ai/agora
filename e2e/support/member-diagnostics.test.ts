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
  await page.goto(`http://127.0.0.1:${address.port}/rooms/${ROOM}`);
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
  await page.setContent('<p role="alert">private outside error</p><p role="status">private outside progress</p>');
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
        level: "info",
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
  assert.deepEqual(report.step, {
    open: false,
    submitting: false,
    hasError: false,
    selected: 0,
    submitDisabled: null,
  });
  assert.deepEqual(report.api, [
    {
      requestId: REQUEST,
      msg: "request completed",
      level: "info",
      method: "POST",
      path: "/rooms/:roomId/members",
      status: 201,
      durationMs: 12,
    },
  ]);
  assert.equal(JSON.stringify(report).includes("private"), false);
  observer.dispose();
});

// fails if: correlation alone admits incomplete logs or any copied field can carry private text
test("only validated member request completions enter the API diagnosis", async (t) => {
  const page = await fixture(t, (request, response) => {
    request.resume();
    response.writeHead(201, { "x-request-id": REQUEST });
    response.end("{}");
  });
  const observer = observeMemberAdds(page, ROOM);
  await page.evaluate(async (room) => {
    await fetch(`/api/rooms/${room}/members`, { method: "POST" }).then((response) => response.text());
  }, ROOM);
  const valid = {
    requestId: REQUEST,
    msg: "request completed",
    level: "info",
    method: "POST",
    path: "/rooms/:roomId/members",
    status: 201,
    durationMs: 12,
  };
  const invalid: unknown[] = [
    null,
    [],
    4,
    true,
    "private log",
    { requestId: REQUEST },
    { ...valid, requestId: { text: "private id" } },
    { ...valid, requestId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3" },
  ];
  for (const [field, values] of [
    ["msg", [undefined, "private message", { text: "private message" }]],
    ["level", [undefined, "private level", { text: "private level" }]],
    ["method", [undefined, "GET", "private method", { text: "private method" }]],
    ["path", [undefined, "/rooms/private-room/members", { text: "private path" }]],
    ["status", [undefined, "private status", { text: "private status" }, 99, 600, 201.5]],
    ["durationMs", [undefined, "private duration", { text: "private duration" }, -1, Infinity]],
  ] as const) {
    for (const value of values) invalid.push({ ...valid, [field]: value });
  }
  const reporting = observer.report(
    [
      ...invalid.map((entry) => JSON.stringify(entry)),
      '{"requestId":"0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2","msg":"request completed","level":"info","method":"POST","path":"/rooms/:roomId/members","status":201,"durationMs":1e999}',
      JSON.stringify(valid),
    ].join("\n"),
  );
  await assert.doesNotReject(reporting);
  const report = await reporting;
  assert.deepEqual(report.api, [
    {
      requestId: REQUEST,
      msg: "request completed",
      level: "info",
      method: "POST",
      path: "/rooms/:roomId/members",
      status: 201,
      durationMs: 12,
    },
  ]);
  assert.equal(JSON.stringify(report).includes("private"), false);
  observer.dispose();
});

// fails if: report reads the step before a finished response's JSON has been sanitized
test("a report waits for the completed response body before reading the step", async (t) => {
  const page = await fixture(t, (request, response) => {
    request.resume();
    response.writeHead(201, { "content-type": "application/json" });
    response.end('{"type":"member.added","seq":9}');
  });
  const reading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  page.on("response", (response) => {
    if (response.request().method() !== "POST") return;
    const json = response.json.bind(response);
    // Playwright is the network boundary: hold only its body read, after the real HTTP request finishes.
    t.mock.method(response, "json", async () => {
      reading.resolve();
      await release.promise;
      return json();
    });
  });
  const observer = observeMemberAdds(page, ROOM);
  await page.evaluate(async (room) => {
    await fetch(`/api/rooms/${room}/members`, { method: "POST" }).then((response) => response.text());
  }, ROOM);
  await reading.promise;
  let stepReads = 0;
  const getByRole = page.getByRole.bind(page);
  t.mock.method(page, "getByRole", (...args: Parameters<typeof getByRole>) => {
    stepReads++;
    return getByRole(...args);
  });
  let reported = false;
  const reporting = observer.report("").then((report) => {
    reported = true;
    return report;
  });
  try {
    // A browser round trip lets premature async continuations run while the body remains held.
    await page.evaluate(() => 0);
    assert.equal(reported, false);
    assert.equal(stepReads, 0);
  } finally {
    release.resolve();
    await reporting;
    observer.dispose();
  }
  assert.deepEqual((await reporting).requests, [
    { state: "finished", status: 201, requestId: null, body: { type: "member.added", seq: 9 } },
  ]);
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
    `<p role="alert">private outside error</p><section aria-label="Add people to Room">
    <input type="checkbox" checked><input type="checkbox"><p role="status">private progress</p>
    <button>Cancel</button><button>Request access</button><button disabled>Add 1 member</button></section>`,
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
    // Cancellation is the observation under test; consuming the rejection prevents an unrelated page error.
    void fetch(`/api/rooms/${room}/members`, { method: "POST", signal: controller.signal }).catch(() => undefined);
  }, ROOM);
  const response = await received.promise;
  assert.deepEqual((await reportWhileHeld()).step, {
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
test("an unsent add records the step's state without its text and ignores unrelated requests", async (t) => {
  const page = await fixture(t, (request, response) => {
    request.resume();
    response.end("{}");
  });
  const observer = observeMemberAdds(page, ROOM);
  await page.setContent(`<section aria-label="Add people to Room">
    <input type="checkbox" checked aria-label="private name"><input type="checkbox">
    <p role="alert">private error</p><button>Cancel</button><button>Request access</button>
    <button>Add 1 member</button></section><p role="status">private outside progress</p>`);
  await page.evaluate(async (room) => {
    await fetch(`/api/rooms/${room}/members`);
    await fetch("/api/rooms/another-room/members", { method: "POST" });
  }, ROOM);
  const report = await observer.report("");
  assert.deepEqual(report.requests, []);
  assert.deepEqual(report.step, {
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

// fails if: a trailing slash loses the Room id, the attachment or original assertion, or observers stay attached
test("a failed close on a trailing-slash Room URL attaches the POST and preserves the assertion", async (t) => {
  const page = await fixture(t, (request, response) => {
    request.resume();
    response.writeHead(503, { "content-type": "application/json" });
    response.end('{"code":"internal_error"}');
  });
  await page.goto(`${page.url()}/`);
  await page.setContent('<section aria-label="Add people to Room"><p role="alert">private error</p></section>');
  const attachments: unknown[] = [];
  const listeners = Reflect.get(page, "listenerCount").call(page, "request");
  await assert.rejects(
    withMemberAddDiagnostics(
      page,
      async () => {
        await page.evaluate(async (room) => {
          await fetch(`/api/rooms/${room}/members`, { method: "POST" }).then((response) => response.text());
        }, ROOM);
        assert.equal(await page.getByRole("region", { name: /^Add people to / }).count(), 0);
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
      step: { open: true, submitting: false, hasError: true, selected: 0, submitDisabled: null },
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
  ['{"type":"message.posted","seq":8,"text":"private message"}', {}],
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

// fails if: a failed API log discards the POST or the step, replaces the action error, or leaks private error text
test("success stays silent and an API log failure retains the POST and the step", async (t) => {
  const page = await fixture(t, (request, response) => {
    request.resume();
    response.writeHead(503, { "content-type": "application/json" });
    response.end('{"code":"internal_error"}');
  });
  await page.setContent('<section aria-label="Add people to Room"><p role="alert">private error</p></section>');
  const listeners = Reflect.get(page, "listenerCount").call(page, "request");
  const captures: unknown[] = [];
  const capture = async (report: unknown) => {
    captures.push(report);
  };
  await withMemberAddDiagnostics(
    page,
    async () => undefined,
    async () => "",
    capture,
  );
  assert.deepEqual(captures, []);
  const original = new Error("original action failure");
  for (const [failure, expected] of [
    [new Error("private log"), "diagnostics unavailable: Error"],
    [new TypeError("private log"), "diagnostics unavailable: TypeError"],
    [new SyntaxError("private log"), "diagnostics unavailable: SyntaxError"],
    [new RangeError("private log"), "diagnostics unavailable: RangeError"],
    [new ReferenceError("private log"), "diagnostics unavailable: ReferenceError"],
    [new EvalError("private log"), "diagnostics unavailable: EvalError"],
    [new URIError("private log"), "diagnostics unavailable: URIError"],
    [new AggregateError([], "private log"), "diagnostics unavailable: AggregateError"],
    [Object.assign(new Error("private log"), { name: "private error name" }), "diagnostics unavailable: Error"],
    ["private log", "diagnostics unavailable: string"],
  ] as const) {
    await assert.rejects(
      withMemberAddDiagnostics(
        page,
        async () => {
          await page.evaluate(async (room) => {
            await fetch(`/api/rooms/${room}/members`, { method: "POST" }).then((response) => response.text());
          }, ROOM);
          throw original;
        },
        async () => {
          throw failure;
        },
        capture,
      ),
      (error) => error === original,
    );
    assert.deepEqual(captures.at(-1), {
      step: { open: true, submitting: false, hasError: true, selected: 0, submitDisabled: null },
      requests: [{ state: "finished", status: 503, requestId: null, body: { code: "internal_error" } }],
      api: { unavailable: expected },
    });
  }
  assert.equal(captures.length, 10);
  assert.equal(Reflect.get(page, "listenerCount").call(page, "request"), listeners);
});

// fails if: failure to attach the unavailable notice replaces the original action error or leaks observers
test("an attachment failure is reported once and cannot replace the action error", async (t) => {
  const page = await fixture(t, (request, response) => {
    request.resume();
    response.end();
  });
  const original = new Error("original failure");
  const captures: unknown[] = [];
  const listeners = Reflect.get(page, "listenerCount").call(page, "request");
  await assert.rejects(
    withMemberAddDiagnostics(
      page,
      async () => {
        throw original;
      },
      async () => "",
      async (report) => {
        captures.push(report);
        throw new TypeError("private attachment error");
      },
    ),
    (error) => error === original,
  );
  assert.equal(captures.length, 2);
  assert.equal(captures[1], "diagnostics unavailable: TypeError");
  assert.equal(Reflect.get(page, "listenerCount").call(page, "request"), listeners);
});
