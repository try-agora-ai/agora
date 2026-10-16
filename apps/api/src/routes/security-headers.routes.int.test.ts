import { HealthResponse, Problem } from "@agora/contracts";
import { makeTestDeps, unreachableRedis } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// fails if: the real app omits security headers on success, failure, or unmatched routes, or enables CORS/HSTS
it.each(["healthy", "unavailable", "not found"])("applies security headers when %s", async (scenario) => {
  const deps = scenario === "unavailable" ? makeTestDeps({ redis: unreachableRedis() }) : makeTestDeps();
  const app = createApp(deps);
  const path = scenario === "not found" ? "/missing" : "/health";

  const res = await app.request(path, { headers: { origin: "https://other.example" } });

  if (scenario === "not found") {
    await expectJson(res, 404, Problem);
  } else {
    await expectJson(res, scenario === "unavailable" ? 503 : 200, HealthResponse);
  }
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("x-frame-options")).toBe("DENY");
  expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  expect(res.headers.get("access-control-allow-origin")).toBeNull();
  expect(res.headers.get("strict-transport-security")).toBeNull();
});
