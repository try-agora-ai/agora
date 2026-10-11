import { HealthResponse } from "@agora/contracts";
import { makeTestDeps, unreachableDb, unreachableRedis } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// falha se: a sonda disser que está tudo bem sem ter falado com o Postgres e com o Redis
it("GET /health responde 200 com Postgres e Redis no ar", async () => {
  const app = createApp(makeTestDeps());

  const res = await app.request("/health");

  const body = await expectJson(res, 200, HealthResponse);
  expect(body).toEqual({ status: "ok", dependencies: { postgres: "up", redis: "up" } });
});

// falha se: o Postgres fora passar despercebido ou a resposta não disser qual dependência caiu
it("GET /health responde 503 e aponta o Postgres quando ele está fora", async () => {
  const app = createApp(makeTestDeps({ db: unreachableDb() }));

  const res = await app.request("/health");

  const body = await expectJson(res, 503, HealthResponse);
  expect(body).toEqual({ status: "unavailable", dependencies: { postgres: "down", redis: "up" } });
});

// falha se: o Redis fora passar despercebido ou a resposta não disser qual dependência caiu
it("GET /health responde 503 e aponta o Redis quando ele está fora", async () => {
  const app = createApp(makeTestDeps({ redis: unreachableRedis() }));

  const res = await app.request("/health");

  const body = await expectJson(res, 503, HealthResponse);
  expect(body).toEqual({ status: "unavailable", dependencies: { postgres: "up", redis: "down" } });
});
