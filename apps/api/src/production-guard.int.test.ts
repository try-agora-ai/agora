import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { z } from "zod";

const API_DIR = fileURLToPath(new URL("..", import.meta.url));

const valid = {
  API_DATABASE_URL: "postgres://agora:agora@127.0.0.1:1/agora_nowhere",
  REDIS_URL: "redis://127.0.0.1:1",
  BETTER_AUTH_SECRET: "a-secret-of-at-least-thirty-two-characters",
  BETTER_AUTH_URL: "https://app.example.com/api/auth",
  GOOGLE_CLIENT_ID: "google-id",
  GOOGLE_CLIENT_SECRET: "google-secret",
  MICROSOFT_CLIENT_ID: "microsoft-id",
  MICROSOFT_CLIENT_SECRET: "microsoft-secret",
};

/** The last line the API logs when it refuses to start. */
const RefusalLine = z.object({ level: z.string(), msg: z.string(), reason: z.string() });

/** Starts the API as `bun run --cwd apps/api dev` does, with only the variables of `env`, and waits for it to exit. */
function startApi(env: Record<string, string>) {
  return spawnSync(process.execPath, ["src/main.ts"], {
    cwd: API_DIR,
    env,
    encoding: "utf8",
    timeout: 20_000,
  });
}

// fails if: the API process starts with the sign-in without a provider on in production
it("the API refuses to start with DEV_SIGN_IN=true and NODE_ENV=production, and says why", () => {
  const run = startApi({ ...valid, NODE_ENV: "production", DEV_SIGN_IN: "true" });

  expect(run.status).toBe(1);
  const line = RefusalLine.parse(JSON.parse(run.stdout.trim().split("\n").at(-1) ?? "{}"));
  expect(line).toMatchObject({ level: "error", msg: "api refused to start" });
  expect(line.reason).toContain("DEV_SIGN_IN");
});

// fails if: the API process starts in production with no email provider, or the reason does not name the variable
it("the API refuses to start in production without RESEND_API_KEY, and says why", () => {
  const run = startApi({ ...valid, NODE_ENV: "production" });

  expect(run.status).toBe(1);
  const line = RefusalLine.parse(JSON.parse(run.stdout.trim().split("\n").at(-1) ?? "{}"));
  expect(line).toMatchObject({ level: "error", msg: "api refused to start" });
  expect(line.reason).toContain("RESEND_API_KEY is required (in production the emails are sent through Resend)");
});

// fails if: the production image of the API runs without NODE_ENV=production, or turns the sign-in without a
// provider on, so the guard of the configuration would not hold there
it("the API image runs with NODE_ENV=production and never sets DEV_SIGN_IN", () => {
  const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
  const finalStage = dockerfile.split(/^FROM /m).at(-1) ?? "";

  expect(finalStage).toMatch(/^ENV NODE_ENV=production$/m);
  expect(dockerfile).not.toContain("DEV_SIGN_IN");
});
