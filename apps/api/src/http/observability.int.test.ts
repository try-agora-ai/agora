import { Problem } from "@agora/contracts";
import { makeTestDeps, unreachableRedis } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// fails if: a request log line comes out without the id, or the id is not returned in the header
it("each request logs one line with the same id returned in the x-request-id header", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);

  const res = await app.request("/health");

  const requestId = res.headers.get("x-request-id");
  expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(deps.logger.lines).toHaveLength(1);
  expect(deps.logger.lines[0]).toMatchObject({
    level: "info",
    msg: "request completed",
    requestId,
    method: "GET",
    path: "/health",
    status: 200,
  });
});

it("two requests get different ids", async () => {
  const app = createApp(makeTestDeps());

  const first = await app.request("/health");
  const second = await app.request("/health");

  expect(first.headers.get("x-request-id")).not.toBe(second.headers.get("x-request-id"));
});

// fails if: a dependency failure is logged without the request id
it("a dependency failure in /health is logged with the request id", async () => {
  const deps = makeTestDeps({ redis: unreachableRedis() });
  const app = createApp(deps);

  const res = await app.request("/health");

  const failure = deps.logger.lines.find((line) => line.msg === "health check failed");
  expect(failure).toMatchObject({ level: "error", dependency: "redis", requestId: res.headers.get("x-request-id") });
});

// fails if: an unhandled error leaks details in the response or is logged without stack and id
it("an unhandled error becomes a 500 in the error format and is logged with stack and request id", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps).get("/boom", () => {
    throw new Error("kaboom");
  });

  const res = await app.request("/boom");

  const body = await expectJson(res, 500, Problem);
  expect(body.code).toBe("internal_error");
  expect(JSON.stringify(body)).not.toContain("kaboom");
  const requestId = res.headers.get("x-request-id");
  expect(body.requestId).toBe(requestId);
  const logged = deps.logger.lines.find((line) => line.msg === "unhandled error");
  expect(logged).toMatchObject({ level: "error", requestId, errorName: "Error" });
  expect(logged).not.toHaveProperty("errorMessage");
  expect(String(logged?.stack)).toMatch(/^\s*at /);
  expect(String(logged?.stack)).not.toContain("kaboom");
});
