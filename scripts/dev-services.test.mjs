import assert from "node:assert/strict";
import { test } from "node:test";
import { devServices, libraryRefusal } from "./dev-services.mjs";

const names = (env, options) => devServices(env, options).map(({ name }) => name);

// fails if: `bun run dev` stops starting one of the three services by default
test("starts the API, the web and the run worker by default", () => {
  assert.deepEqual(names({}), ["@agora/api", "@agora/web", "@agora/run-worker"]);
});

// fails if: the demo's step 5 cannot restart the run worker without taking the API and the web down with it (#23)
test("leaves the run worker out with DEV_RUN_WORKER=false", () => {
  assert.deepEqual(names({ DEV_RUN_WORKER: "false" }), ["@agora/api", "@agora/web"]);
});

// fails if: the service runs anything other than its package's own `dev` script
test("runs each service as `bun run --cwd <dir> dev`", () => {
  assert.deepEqual(devServices({})[2], {
    name: "@agora/run-worker",
    command: "bun",
    args: ["run", "--cwd", "apps/run-worker", "dev"],
  });
});

// fails if: `bun run dev:library` leaves out the Connectors, which send the Library's files to the Core (#652)
test("with the Library, the Connectors start too, from their package's own `dev` script", () => {
  assert.deepEqual(names({}, { library: true }), [
    "@agora/api",
    "@agora/web",
    "@agora/run-worker",
    "@agora/connectors",
  ]);
  assert.deepEqual(devServices({}, { library: true })[3], {
    name: "@agora/connectors",
    command: "bun",
    args: ["run", "--cwd", "apps/connectors", "dev"],
  });
});

// fails if: `bun run dev:library` in a worktree that shares the main checkout's infrastructure starts containers in
// that project with this checkout's compose.yaml, which recreates the others' Postgres (#652)
test("with the Library, a worktree on the main checkout's infrastructure is refused and told to take its own", () => {
  const root = "/work/agora-wt-652/";
  assert.match(
    libraryRefusal({ COMPOSE_FILE: "/work/agora/compose.yaml" }, root) ?? "",
    /bun run worktree:env --own-infra/,
  );
  assert.equal(libraryRefusal({}, root), null);
  assert.equal(libraryRefusal({ COMPOSE_FILE: "/work/agora-wt-652/compose.yaml" }, root), null);
  assert.equal(libraryRefusal({ COMPOSE_FILE: "compose.yaml" }, root), null);
});
