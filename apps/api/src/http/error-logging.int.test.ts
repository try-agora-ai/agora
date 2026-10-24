import { Problem } from "@agora/contracts";
import { makeTestDeps, unreachableDb, unreachableRedis } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { loadConfig } from "../config.ts";
import { expectJson } from "../testing/expect-json.ts";

const canary = "zzcanary-private-content";

function linesContainingCanary(lines: readonly unknown[]): unknown[] {
  return lines.filter((line) => JSON.stringify(line).toLowerCase().includes(canary));
}

// fails if: the log scan is case-sensitive or checks only one line
it("the canary scan finds uppercase private content in any log line", () => {
  expect(linesContainingCanary([{ msg: "safe" }, { detail: "ZZCANARY-PRIVATE-CONTENT" }])).toEqual([
    { detail: "ZZCANARY-PRIVATE-CONTENT" },
  ]);
});

// fails if: an exception message or the first stack line leaks into any request log
it("an unhandled error logs its class and request id without private content", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps).get("/private-error", () => {
    throw new Error(`Private message: ${canary.toUpperCase()}`);
  });

  const res = await app.request("/private-error");

  const body = await expectJson(res, 500, Problem);
  expect(body.code).toBe("internal_error");
  expect(body.requestId).toBe(res.headers.get("x-request-id"));
  expect(deps.logger.lines.find((line) => line.msg === "unhandled error")).toMatchObject({
    errorName: "Error",
    requestId: res.headers.get("x-request-id"),
  });
  expect(linesContainingCanary(deps.logger.lines)).toEqual([]);
});

// fails if: the explicit development setting does not restore the complete stack for local debugging
it("development can explicitly include the error message in the stack", async () => {
  const deps = makeTestDeps();
  const config = loadConfig({
    API_DATABASE_URL: "postgres://unused/test",
    REDIS_URL: "redis://unused",
    BETTER_AUTH_SECRET: "unused-secret-of-at-least-32-characters",
    BETTER_AUTH_URL: "http://web.test/api/auth",
    GOOGLE_CLIENT_ID: "unused",
    GOOGLE_CLIENT_SECRET: "unused",
    MICROSOFT_CLIENT_ID: "unused",
    MICROSOFT_CLIENT_SECRET: "unused",
    NODE_ENV: "development",
    LOG_ERROR_STACK_FULL: "true",
  });
  const app = createApp(deps, config).get("/development-error", () => {
    throw new Error(canary);
  });

  const res = await app.request("/development-error");

  expect((await expectJson(res, 500, Problem)).code).toBe("internal_error");
  const logged = deps.logger.lines.find((line) => line.msg === "unhandled error");
  expect(logged?.stack).toContain("Error: zzcanary-private-content");
  expect(logged).not.toHaveProperty("errorMessage");
  expect(linesContainingCanary(deps.logger.lines)).toHaveLength(1);
});

// fails if: a request log contains a route parameter instead of the registered route pattern
it.each([false, true])("parameterized routes log their pattern when failing is %s", async (failing) => {
  const deps = makeTestDeps();
  const app = createApp(deps).get("/private/:value", (c) => {
    if (failing) throw new Error("Unexpected failure");
    return c.json({ ok: true });
  });

  const res = await app.request(`/private/${canary}`);

  expect(res.status).toBe(failing ? 500 : 200);
  expect(deps.logger.lines.find((line) => line.msg === "request completed")).toMatchObject({ path: "/private/:value" });
  if (failing) {
    expect(deps.logger.lines.find((line) => line.msg === "unhandled error")).toMatchObject({ path: "/private/:value" });
  }
  expect(linesContainingCanary(deps.logger.lines)).toEqual([]);
});

// fails if: the request log of a registered route carries its query string
it("a registered route called with a query string logs its pattern without the query", async () => {
  const deps = makeTestDeps();

  const res = await createApp(deps).request(`/example/greeting?name=${canary}`);

  expect(res.status).toBe(200);
  expect(deps.logger.lines).toEqual([
    expect.objectContaining({ msg: "request completed", path: "/example/greeting", status: 200 }),
  ]);
  expect(linesContainingCanary(deps.logger.lines)).toEqual([]);
});

// fails if: a raw Postgres error loses its SQLSTATE or leaks the duplicate value from detail
it("an unhandled unique violation logs SQLSTATE without the inserted value", async () => {
  const deps = makeTestDeps();
  const client = await deps.db.$client.connect();
  try {
    await client.query("CREATE TEMP TABLE log_redaction_probe (value text UNIQUE)");
    await client.query("INSERT INTO log_redaction_probe (value) VALUES ($1)", [canary]);
    const app = createApp(deps).get("/duplicate", async (c) => {
      await client.query("INSERT INTO log_redaction_probe (value) VALUES ($1)", [canary]);
      return c.json({ ok: true });
    });

    const res = await app.request("/duplicate");

    expect((await expectJson(res, 500, Problem)).code).toBe("internal_error");
    expect(deps.logger.lines.find((line) => line.msg === "unhandled error")).toMatchObject({
      errorCode: "23505",
      path: "/duplicate",
      requestId: res.headers.get("x-request-id"),
    });
    expect(linesContainingCanary(deps.logger.lines)).toEqual([]);
  } finally {
    await client.query("DROP TABLE IF EXISTS log_redaction_probe");
    client.release();
  }
});

// fails if: Drizzle hides SQLSTATE or its query and cause leak the invalid input into any log line
it("an unhandled Drizzle conversion error logs SQLSTATE without the echoed input", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps).get("/invalid-number", async (c) => {
    await deps.db.execute("SELECT 'ZZCANARY-PRIVATE-CONTENT'::integer");
    return c.json({ ok: true });
  });

  const res = await app.request("/invalid-number");

  expect((await expectJson(res, 500, Problem)).code).toBe("internal_error");
  expect(deps.logger.lines.find((line) => line.msg === "unhandled error")).toMatchObject({
    errorName: "DrizzleQueryError",
    errorCode: "22P02",
  });
  expect(linesContainingCanary(deps.logger.lines)).toEqual([]);
});

// fails if: unknown paths are copied to logs instead of a fixed fallback
it.each(["/missing/zzcanary-private-content", "/ZZCANARY-PRIVATE-CONTENT?private=zzcanary-private-content"])(
  "an unmatched request uses a fixed log path (%s)",
  async (path) => {
    const deps = makeTestDeps();

    const res = await createApp(deps).request(path);

    expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
    expect(deps.logger.lines).toEqual([
      expect.objectContaining({ msg: "request completed", path: "unmatched", status: 404 }),
    ]);
    expect(linesContainingCanary(deps.logger.lines)).toEqual([]);
  },
);

// fails if: an error without a matched route logs the wildcard middleware instead of the fixed fallback
it("an error in the not-found handler uses the fixed unmatched path", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps).notFound(() => {
    throw new Error(canary);
  });

  const res = await app.request(`/missing/${canary}`);

  expect((await expectJson(res, 500, Problem)).code).toBe("internal_error");
  // The origin check (ADR-0055) sits between requestContext and the not-found handler, so the error is answered
  // inside the chain and the request gets its closing line, as when a route throws.
  expect(deps.logger.lines).toEqual([
    expect.objectContaining({ msg: "unhandled error", path: "unmatched" }),
    expect.objectContaining({ msg: "request completed", path: "unmatched", status: 500 }),
  ]);
  expect(linesContainingCanary(deps.logger.lines)).toEqual([]);
});

// fails if: health check failures bypass the shared error allowlist
it("health failures log neither error messages nor private error fields", async () => {
  const deps = makeTestDeps({ db: unreachableDb(), redis: unreachableRedis() });

  const res = await createApp(deps).request("/health");

  expect(res.status).toBe(503);
  const failures = deps.logger.lines.filter((line) => line.msg === "health check failed");
  expect(failures).toHaveLength(2);
  for (const failure of failures) {
    expect(failure).toHaveProperty("errorName");
    expect(failure).not.toHaveProperty("errorMessage");
    expect(failure).not.toHaveProperty("detail");
    expect(failure).not.toHaveProperty("cause");
    expect(failure.stack).toMatch(/^\s*at /);
  }
  expect(linesContainingCanary(deps.logger.lines)).toEqual([]);
});
