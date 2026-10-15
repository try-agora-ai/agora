import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

// fails if: the cloud fallback declaration is accepted on a local machine or in CI
test("the integration setup refuses the Redis stand-in outside a cloud session before connecting", () => {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", 'import setup from "./tests/global-setup.ts"; await setup({ name: "guard" });'],
    {
      cwd: new URL("..", import.meta.url),
      env: {
        ...process.env,
        TEST_DATABASE_ADMIN_URL: "postgres://agora:agora@127.0.0.1:1/agora_test_guard",
        TEST_REDIS_URL: "redis://127.0.0.1:1",
        AGORA_CLOUD_REDIS_FALLBACK: "true",
        CLAUDE_CODE_REMOTE: "false",
      },
      encoding: "utf8",
    },
  );

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /AGORA_CLOUD_REDIS_FALLBACK is set outside a Claude Code cloud session/);
  assert.match(result.stderr, /remove the variable from .env/);
});
