import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import App from "./App.tsx";
import { createApiClient } from "./lib/api.ts";
import { fakeApiFetch } from "./testing/fake-api.ts";

const greeting = {
  status: 200,
  body: { message: "Hello, Ágora!", servedAt: "2026-01-01T00:00:00.000Z" },
};
const GREETING_PATH = `/api/example/greeting?name=${encodeURIComponent("Ágora")}`;

// falha se: a página inicial não chamar a API ou não mostrar o que ela respondeu
it("mostra a saudação da API e o estado de cada dependência", async () => {
  const api = fakeApiFetch({
    "/api/health": { status: 200, body: { status: "ok", dependencies: { postgres: "up", redis: "up" } } },
    [GREETING_PATH]: greeting,
  });

  render(<App client={createApiClient({ fetch: api.fetch })} />);

  expect(await screen.findByText("Hello, Ágora!")).toBeVisible();
  expect(within(await screen.findByRole("listitem", { name: "Postgres" })).getByText("up")).toBeVisible();
  expect(within(screen.getByRole("listitem", { name: "Redis" })).getByText("up")).toBeVisible();
  expect(api.requests.toSorted()).toEqual([GREETING_PATH, "/api/health"].toSorted());
});

// falha se: a página tratar um 503 como sucesso ou esconder qual dependência caiu
it("com a API respondendo 503, mostra qual dependência está fora", async () => {
  const api = fakeApiFetch({
    "/api/health": { status: 503, body: { status: "unavailable", dependencies: { postgres: "up", redis: "down" } } },
    [GREETING_PATH]: greeting,
  });

  render(<App client={createApiClient({ fetch: api.fetch })} />);

  expect(within(await screen.findByRole("listitem", { name: "Redis" })).getByText("down")).toBeVisible();
  expect(within(screen.getByRole("listitem", { name: "Postgres" })).getByText("up")).toBeVisible();
});

// falha se: a página ficar carregando para sempre quando a API não responde
it("com a API fora do ar, avisa que não conseguiu falar com ela", async () => {
  const api = fakeApiFetch({
    "/api/health": new TypeError("Failed to fetch"),
    [GREETING_PATH]: new TypeError("Failed to fetch"),
  });

  render(<App client={createApiClient({ fetch: api.fetch })} />);

  expect(await screen.findAllByText("Could not reach the API.")).toHaveLength(2);
});

// falha se: uma resposta fora do contrato for mostrada como se fosse válida
it("resposta fora do contrato é tratada como erro, não exibida", async () => {
  const api = fakeApiFetch({
    "/api/health": { status: 200, body: { status: "ok", dependencies: { postgres: "up", redis: "up" } } },
    [GREETING_PATH]: { status: 200, body: { text: "not the contract" } },
  });

  render(<App client={createApiClient({ fetch: api.fetch })} />);

  expect(await screen.findByText("The API answered in an unexpected format.")).toBeVisible();
  expect(screen.queryByText("not the contract")).toBeNull();
});
