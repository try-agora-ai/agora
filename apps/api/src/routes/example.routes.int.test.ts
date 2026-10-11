import { GreetingResponse, Problem } from "@agora/contracts";
import { makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// fails if: the response leaves the format agreed in @agora/contracts
it("GET /example/greeting answers in the contract format", async () => {
  const app = createApp(makeTestDeps()); // the test clock is fixed at 2026-01-01

  const res = await app.request("/example/greeting?name=Ada");

  const body = await expectJson(res, 200, GreetingResponse);
  expect(body).toEqual({ message: "Hello, Ada!", servedAt: "2026-01-01T00:00:00.000Z" });
});

// fails if: input outside the contract reaches the use case, or the error leaves the error format
it.each([
  { name: "missing parameter", path: "/example/greeting" },
  { name: "name with only spaces", path: "/example/greeting?name=%20%20" },
  { name: "name with 81 characters", path: `/example/greeting?name=${"a".repeat(81)}` },
])("GET /example/greeting rejects invalid input with 400: $name", async ({ path }) => {
  const app = createApp(makeTestDeps());

  const res = await app.request(path);

  const body = await expectJson(res, 400, Problem);
  expect(body.code).toBe("validation_failed");
  expect(res.headers.get("content-type")).toContain("application/problem+json");
});

// fails if: an unknown route answers outside the API error format
it("an unknown route answers 404 in the error format", async () => {
  const app = createApp(makeTestDeps());

  const res = await app.request("/nope");

  const body = await expectJson(res, 404, Problem);
  expect(body.code).toBe("not_found");
});
