import assert from "node:assert/strict";
import { test } from "node:test";
import { devServices } from "./dev-services.mjs";

const names = (env) => devServices(env).map(({ name }) => name);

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
