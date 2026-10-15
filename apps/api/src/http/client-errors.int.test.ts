import { GreetingQuery, Problem } from "@agora/contracts";
import { makeTestDeps } from "@agora/domain/testing";
import { HTTPException } from "hono/http-exception";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";
import { validate } from "./validate.ts";

// fails if: malformed JSON becomes a 500, leaks parser details, or produces an error log
it("malformed JSON answers 400 in the error format and only logs request completion", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps).post("/body", validate("json", GreetingQuery), (c) => c.json(c.req.valid("json")));

  const res = await app.request("/body", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not json",
  });

  const body = await expectJson(res, 400, Problem);
  expect(res.headers.get("content-type")).toContain("application/problem+json");
  expect(body.status).toBe(400);
  expect(body.code).toBe("validation_failed");
  expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(body.requestId).toBe(res.headers.get("x-request-id"));
  expect(body.detail).toBeUndefined();
  expect(JSON.stringify(body)).not.toContain("{not json");
  expect(JSON.stringify(body)).not.toContain("Malformed JSON");
  expect(deps.logger.lines).toHaveLength(1);
  expect(deps.logger.lines[0]).toMatchObject({
    level: "info",
    msg: "request completed",
    requestId: body.requestId,
    method: "POST",
    path: "/body",
    status: 400,
  });
});

// fails if: a client HTTPException loses its status or code, or is logged as an internal error
it.each([
  { status: 401, code: "unauthorized" },
  { status: 404, code: "not_found" },
  { status: 413, code: "payload_too_large" },
  { status: 403, code: "bad_request" },
  { status: 429, code: "bad_request" },
  { status: 451, code: "bad_request" },
] as const)("HTTPException($status) answers $code and only logs request completion", async ({ status, code }) => {
  const deps = makeTestDeps();
  const app = createApp(deps).get("/client-error", () => {
    throw new HTTPException(status);
  });

  const res = await app.request("/client-error");

  const body = await expectJson(res, status, Problem);
  expect(res.headers.get("content-type")).toContain("application/problem+json");
  expect(body.status).toBe(status);
  expect(body.code).toBe(code);
  expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(body.requestId).toBe(res.headers.get("x-request-id"));
  expect(body.detail).toBeUndefined();
  expect(deps.logger.lines).toHaveLength(1);
  expect(deps.logger.lines[0]).toMatchObject({
    level: "info",
    msg: "request completed",
    requestId: body.requestId,
    method: "GET",
    path: "/client-error",
    status,
  });
});

// fails if: a client exception's message or custom response is returned to the caller
it("a client HTTPException keeps its raw message and custom response private", async () => {
  const app = createApp(makeTestDeps()).get("/private-error", () => {
    throw new HTTPException(400, {
      message: "private parser message",
      res: new Response("private request body", { status: 400 }),
    });
  });

  const res = await app.request("/private-error");

  expect(res.headers.get("content-type")).toContain("application/problem+json");
  const body = await expectJson(res, 400, Problem);
  expect(body.code).toBe("validation_failed");
  expect(body.detail).toBeUndefined();
  expect(JSON.stringify(body)).not.toContain("private parser message");
  expect(JSON.stringify(body)).not.toContain("private request body");
});

// fails if: a server HTTPException becomes a client error, loses its error log, or logs private exception text
it.each([500, 503] as const)("HTTPException(%i) remains a logged 500 internal error", async (status) => {
  const deps = makeTestDeps();
  const app = createApp(deps).get("/server-error", () => {
    throw new HTTPException(status, { message: "private server failure" });
  });

  const res = await app.request("/server-error");

  const body = await expectJson(res, 500, Problem);
  expect(res.headers.get("content-type")).toContain("application/problem+json");
  expect(body.status).toBe(500);
  expect(body.code).toBe("internal_error");
  expect(body.detail).toBeUndefined();
  expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(body.requestId).toBe(res.headers.get("x-request-id"));
  expect(JSON.stringify(body)).not.toContain("private server failure");
  expect(JSON.stringify(body)).not.toContain("stack");
  const logged = deps.logger.lines.find((line) => line.msg === "unhandled error");
  expect(logged).toMatchObject({
    level: "error",
    requestId: body.requestId,
    errorName: "HTTPException",
    path: "/server-error",
  });
  expect(logged).not.toHaveProperty("errorMessage");
  expect(logged?.stack).toMatch(/^\s*at /);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("private server failure");
});
