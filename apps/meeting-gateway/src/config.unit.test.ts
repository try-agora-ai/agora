import { expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config.ts";

const required = {
  MEETING_GATEWAY_API_URL: "http://api.internal:3000",
  MEETING_GATEWAY_TOKEN: "a-meeting-gateway-token-of-32-chars-at-least",
};

// fails if: the gateway starts without the API's address or its token, or with a token too short to be one
it.each([
  [{}, "MEETING_GATEWAY_API_URL is required; MEETING_GATEWAY_TOKEN is required"],
  [{ ...required, MEETING_GATEWAY_TOKEN: "short" }, "MEETING_GATEWAY_TOKEN is invalid (at least 32 characters)"],
])("refuses %j", (env, message) => {
  expect(() => loadConfig(env)).toThrow(new ConfigError(`Invalid environment: ${message}`));
});

// fails if: the lobby, the ceiling or the sandbox do not take the issue's values by default
it("waits 10 minutes in the lobby and attends up to 3 hours by default, with the browser's sandbox on", () => {
  const config = loadConfig({ ...required, MEETING_GATEWAY_PROFILE_DIR: "/tmp/meetings" });
  expect(config.times).toEqual({ lobbyMs: 600_000, maxMs: 10_800_000, reportMs: 5_000, aloneMs: 60_000 });
  expect(config.browser).toEqual({ noSandbox: false });
  expect(config.profileRoot).toBe("/tmp/meetings");
});
