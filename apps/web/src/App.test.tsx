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

// fails if: the home page does not call the API or does not show what it answered
it("shows the API greeting and the state of each dependency", async () => {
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

// fails if: the page treats a 503 as success or hides which dependency is down
it("with the API answering 503, shows which dependency is down", async () => {
  const api = fakeApiFetch({
    "/api/health": { status: 503, body: { status: "unavailable", dependencies: { postgres: "up", redis: "down" } } },
    [GREETING_PATH]: greeting,
  });

  render(<App client={createApiClient({ fetch: api.fetch })} />);

  expect(within(await screen.findByRole("listitem", { name: "Redis" })).getByText("down")).toBeVisible();
  expect(within(screen.getByRole("listitem", { name: "Postgres" })).getByText("up")).toBeVisible();
});

// fails if: the page keeps loading forever when the API does not answer
it("with the API down, says it could not reach it", async () => {
  const api = fakeApiFetch({
    "/api/health": new TypeError("Failed to fetch"),
    [GREETING_PATH]: new TypeError("Failed to fetch"),
  });

  render(<App client={createApiClient({ fetch: api.fetch })} />);

  expect(await screen.findAllByText("Could not reach the API.")).toHaveLength(2);
});

// fails if: a response outside the contract is shown as if it were valid
it("a response outside the contract is treated as an error, not displayed", async () => {
  const api = fakeApiFetch({
    "/api/health": { status: 200, body: { status: "ok", dependencies: { postgres: "up", redis: "up" } } },
    [GREETING_PATH]: { status: 200, body: { text: "not the contract" } },
  });

  render(<App client={createApiClient({ fetch: api.fetch })} />);

  expect(await screen.findByText("The API answered in an unexpected format.")).toBeVisible();
  expect(screen.queryByText("not the contract")).toBeNull();
});
