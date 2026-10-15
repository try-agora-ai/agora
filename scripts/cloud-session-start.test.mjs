import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

function cloudSession(t) {
  const root = mkdtempSync(join(tmpdir(), "agora-cloud-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  mkdirSync(join(root, "scripts/cloud"), { recursive: true });
  copyFileSync(new URL("cloud/session-start.sh", import.meta.url), join(root, "scripts/cloud/session-start.sh"));
  writeFileSync(join(root, "package.json"), '{"packageManager": "bun@1.4.3"}\n');
  writeFileSync(join(root, ".env.example"), "POSTGRES_PORT=5432\nREDIS_PORT=6379\n");
  symlinkSync(process.execPath, join(bin, "node"));
  // Only the external services are simulated; the actual hook runs twice, including its fallback and .env writes.
  const stub = join(bin, "cloud-command");
  writeFileSync(
    stub,
    `#!/bin/bash
case "\${0##*/}" in
  bun) [ "\${1:-}" != --version ] || echo 1.4.3 ;;
  pg_lsclusters) echo '18 main 5432 online postgres' ;;
  pg_isready) exit 0 ;;
  psql) cat >/dev/null; echo 18.0 ;;
  runuser) shift 3; exec "$@" ;;
  sudo) shift; exec "$@" ;;
  service) [ "$1" != redis-server ] || touch "$TMPDIR/redis-started" ;;
  redis-cli)
    if [ "$3" = ping ]; then [ ! -f "$TMPDIR/redis-started" ] || echo PONG
    else printf 'redis_version:7.0.15\\r\\n'; fi ;;
  docker)
    if [ "$1" = compose ] && [ "$2" = up ]; then
      echo 'Docker Hub unavailable: first fallback reason' >&2
      exit 1
    fi ;;
  awk)
    if [ "\${*: -1}" = /etc/redis/redis.conf ]; then echo 6379
    else exec /usr/bin/awk "$@"; fi ;;
  timeout)
    shift
    if [ "$1" = bash ] && [ "\${2:-}" = -c ]; then exit 1; fi
    exec "$@" ;;
esac
`,
    { mode: 0o755 },
  );
  for (const command of [
    "bun",
    "pg_lsclusters",
    "pg_isready",
    "psql",
    "runuser",
    "sudo",
    "service",
    "redis-cli",
    "docker",
    "awk",
    "timeout",
  ])
    symlinkSync(stub, join(bin, command));

  return {
    log: join(root, "agora-cloud-session-start.log"),
    run() {
      return spawnSync("bash", ["scripts/cloud/session-start.sh"], {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          TMPDIR: root,
          AGORA_NODE_DIR: root,
          AGORA_CLOUD_INFRA: "services",
          CLAUDE_CODE_REMOTE: "true",
          CLAUDE_ENV_FILE: "",
        },
        encoding: "utf8",
        input: "",
      });
    },
  };
}

// fails if: resuming a cloud session erases why Valkey failed on the first execution
test("two cloud hook executions keep the first fallback reason in the log", (t) => {
  const session = cloudSession(t);
  const first = session.run();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /WARNING: Valkey could not be started/);
  assert.match(readFileSync(session.log, "utf8"), /Docker Hub unavailable: first fallback reason/);

  const resumed = session.run();
  assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
  assert.match(resumed.stdout, /WARNING: Valkey could not be started/);
  assert.match(readFileSync(session.log, "utf8"), /Docker Hub unavailable: first fallback reason/);
});

// fails if: the cloud log grows across sessions without rotating, or rotation discards the previous failure
test("a cloud log of one MiB rotates once and retains its diagnostics", (t) => {
  const session = cloudSession(t);
  writeFileSync(session.log, `First failure before rotation\n${"x".repeat(1_048_576)}`);

  const result = session.run();

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(readFileSync(session.log).length < 1_048_576);
  assert.match(readFileSync(`${session.log}.previous`, "utf8"), /^First failure before rotation/);
  assert.match(result.stdout, /\.log\.previous/);
});
