import { Problem } from "@agora/contracts";
import { makeTestDeps, unreachableRedis } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// falha se: uma linha de log da requisição sair sem o id, ou o id não voltar no cabeçalho
it("cada requisição registra uma linha com o mesmo id devolvido no cabeçalho x-request-id", async () => {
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

it("duas requisições recebem ids diferentes", async () => {
  const app = createApp(makeTestDeps());

  const first = await app.request("/health");
  const second = await app.request("/health");

  expect(first.headers.get("x-request-id")).not.toBe(second.headers.get("x-request-id"));
});

// falha se: a falha de uma dependência for registrada sem o id da requisição
it("a falha de uma dependência em /health é registrada com o id da requisição", async () => {
  const deps = makeTestDeps({ redis: unreachableRedis() });
  const app = createApp(deps);

  const res = await app.request("/health");

  const failure = deps.logger.lines.find((line) => line.msg === "health check failed");
  expect(failure).toMatchObject({ level: "error", dependency: "redis", requestId: res.headers.get("x-request-id") });
});

// falha se: um erro não tratado vazar detalhes na resposta ou for registrado sem stack e sem id
it("erro não tratado vira 500 no formato de erro e é registrado com stack e id da requisição", async () => {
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
  expect(logged).toMatchObject({ level: "error", requestId, errorMessage: "kaboom" });
  expect(String(logged?.stack)).toContain("Error: kaboom");
});
