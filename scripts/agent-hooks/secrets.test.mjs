import assert from "node:assert/strict";
import { test } from "node:test";
import { scanDiff } from "./secrets.mjs";

// Built at run time, so this file never holds a value in the shape it looks for.
const repeat = (text, times) => text.repeat(times);
const SHAPES = [
  ["GitHub token", `const t = "ghp_${repeat("a1", 18)}";`],
  ["GitHub token", `github_pat_${repeat("a1", 20)}`],
  ["AWS access key", `key=${"AKIA"}${repeat("A1", 8)}`],
  ["Anthropic key", `${"sk-ant-"}${repeat("a1", 12)}`],
  ["OpenAI key", `sk-proj-abc${"T3BlbkFJ"}${repeat("a1", 12)}`],
  ["Slack token", `${"xoxb-"}${repeat("1a", 12)}`],
  ["Stripe live key", `${"sk_live_"}${repeat("1a", 12)}`],
  ["Google API key", `AIza${repeat("a", 35)}`],
  ["Resend key", `RESEND_API_KEY=${"re_"}${repeat("aB1", 11)}`],
  ["Resend key", `${"re_"}abcd1234_${repeat("xY9", 8)}`],
  ["Google OAuth secret", `GOOGLE_CLIENT_SECRET=${"GOCSPX-"}${repeat("aB1_", 7)}`],
  ["private key", `-----BEGIN RSA ${"PRIVATE KEY"}-----`],
  ["private key", `-----BEGIN ${"PRIVATE KEY"}-----`],
  ["database URL with a password", `postgres://agora:${repeat("s3", 8)}@db.railway.internal:5432/agora`],
  ["JSON web token", `eyJ${repeat("a", 20)}.eyJ${repeat("b", 20)}.${repeat("c", 20)}`],
];
const diff = (file, ...added) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,0 +7,${added.length} @@\n${added.map((line) => `+${line}`).join("\n")}\n`;

for (const [kind, line] of SHAPES) {
  // fails if: this shape of secret reaches a commit
  test(`finds a ${kind}`, () => {
    assert.deepEqual(scanDiff(diff("a.ts", line)), [{ file: "a.ts", line: 7, kind }]);
  });
}

test("reports the right file and line among several hunks", () => {
  // fails if: the refusal points at a place the agent cannot find
  const text = `${diff("a.ts", "ok")}${diff("b.ts", "ok", SHAPES[0][1])}`;
  assert.deepEqual(scanDiff(text), [{ file: "b.ts", line: 8, kind: "GitHub token" }]);
});

test("never carries the value in a finding", () => {
  // fails if: the refusal copies the secret into the agent's transcript
  assert.equal(JSON.stringify(scanDiff(diff("a.ts", SHAPES[0][1]))).includes("ghp_"), false);
});

test("a removed secret is not a finding", () => {
  // fails if: taking a secret out of the code is refused
  assert.deepEqual(scanDiff(`--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,0 @@\n-${SHAPES[0][1]}\n`), []);
});

for (const file of [".env", "apps/api/.env.local", "certs/server.pem", "id_rsa", "id_ed25519"]) {
  // fails if: a file made of secrets is committed, whatever its lines look like
  test(`refuses the file ${file}`, () => {
    assert.deepEqual(scanDiff(diff(file, "A=1")), [{ file, line: 1, kind: "file that holds secrets" }]);
  });
}

for (const line of [
  "postgres://agora:agora@localhost:5432/agora",
  "postgres://agora:averylongpassword@localhost:5432/agora",
  "postgres://agora:averylongpassword@postgres:5432/agora",
  `postgres://$\{USER}:$\{PASSWORD}@db.internal:5432/agora`,
  "redis://default:$REDIS_PASSWORD@redis.internal:6379",
  'const token = "not-a-real-token";',
  "sk-ant-short",
  "the word AKIA alone",
  "re_compute_the_whole_thing_for_every_single_room",
  "RESEND_API_KEY=",
  "GOOGLE_CLIENT_SECRET=GOCSPX-",
  `${"AKIA"}IOSFODNN7EXAMPLE`,
  "BEGIN PRIVATE KEY without dashes",
  "// ghp_ prefix in a comment",
]) {
  // fails if: an ordinary line stops a commit, which teaches agents to work around the scan
  test(`does not flag: ${line}`, () => {
    assert.deepEqual(scanDiff(diff("a.ts", line)), []);
  });
}

test("does not flag .env.example", () => {
  // fails if: the documented example of the environment cannot be committed
  assert.deepEqual(scanDiff(diff(".env.example", "A=")), []);
});
