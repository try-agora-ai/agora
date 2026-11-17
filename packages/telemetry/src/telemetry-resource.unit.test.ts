import { afterEach, expect, it, vi } from "vitest";
import { telemetryResource } from "./telemetry.ts";

// #1078: the alerts join each series to `target_info` by job and instance; without an id per process, the staging and
// production processes of a service share one instance and the join mixes their environments.

afterEach(() => vi.unstubAllEnvs());

it("gives each process its own instance id, beside the service's name", () => {
  const first = telemetryResource("agora-run-worker").attributes;
  const second = telemetryResource("agora-run-worker").attributes;

  expect(first["service.name"]).toBe("agora-run-worker");
  expect(first["service.instance.id"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(second["service.instance.id"]).not.toBe(first["service.instance.id"]);
});

it("keeps the instance id and the environment the variables give", () => {
  vi.stubEnv("OTEL_RESOURCE_ATTRIBUTES", "service.instance.id=fixed,deployment.environment.name=production");

  const attributes = telemetryResource("agora-api").attributes;

  expect(attributes["service.instance.id"]).toBe("fixed");
  expect(attributes["deployment.environment.name"]).toBe("production");
});
