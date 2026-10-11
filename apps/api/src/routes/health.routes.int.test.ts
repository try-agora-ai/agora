import { HealthResponse } from "@agora/contracts";
import { makeTestDeps, unreachableDb, unreachableRedis } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// fails if: the probe says all is well without having talked to Postgres and Redis
it("GET /health answers 200 with Postgres and Redis up", async () => {
  const app = createApp(makeTestDeps());

  const res = await app.request("/health");

  const body = await expectJson(res, 200, HealthResponse);
  expect(body).toEqual({ status: "ok", dependencies: { postgres: "up", redis: "up" } });
});

// fails if: Postgres being down goes unnoticed, or the response does not say which dependency is down
it("GET /health answers 503 and points at Postgres when it is down", async () => {
  const app = createApp(makeTestDeps({ db: unreachableDb() }));

  const res = await app.request("/health");

  const body = await expectJson(res, 503, HealthResponse);
  expect(body).toEqual({ status: "unavailable", dependencies: { postgres: "down", redis: "up" } });
});

// fails if: Redis being down goes unnoticed, or the response does not say which dependency is down
it("GET /health answers 503 and points at Redis when it is down", async () => {
  const app = createApp(makeTestDeps({ redis: unreachableRedis() }));

  const res = await app.request("/health");

  const body = await expectJson(res, 503, HealthResponse);
  expect(body).toEqual({ status: "unavailable", dependencies: { postgres: "up", redis: "down" } });
});
