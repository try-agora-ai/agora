import { GreetingResponse, Problem } from "@agora/contracts";
import { makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// falha se: a resposta sair do formato combinado em @agora/contracts
it("GET /example/greeting responde no formato do contrato", async () => {
  const app = createApp(makeTestDeps()); // relógio de teste fixo em 2026-01-01

  const res = await app.request("/example/greeting?name=Ada");

  const body = await expectJson(res, 200, GreetingResponse);
  expect(body).toEqual({ message: "Hello, Ada!", servedAt: "2026-01-01T00:00:00.000Z" });
});

// falha se: uma entrada fora do contrato chegar ao caso de uso ou o erro sair fora do formato
it.each([
  { name: "sem o parâmetro", path: "/example/greeting" },
  { name: "nome só com espaços", path: "/example/greeting?name=%20%20" },
  { name: "nome com 81 caracteres", path: `/example/greeting?name=${"a".repeat(81)}` },
])("GET /example/greeting recusa entrada inválida com 400: $name", async ({ path }) => {
  const app = createApp(makeTestDeps());

  const res = await app.request(path);

  const body = await expectJson(res, 400, Problem);
  expect(body.code).toBe("validation_failed");
  expect(res.headers.get("content-type")).toContain("application/problem+json");
});

// falha se: rota inexistente responder fora do formato de erro da API
it("rota que não existe responde 404 no formato de erro", async () => {
  const app = createApp(makeTestDeps());

  const res = await app.request("/nope");

  const body = await expectJson(res, 404, Problem);
  expect(body.code).toBe("not_found");
});
