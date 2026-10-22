import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

// #260: the command as the founder and the orchestrator run it, in a process of its own.

const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "agora-proof-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

/** The command with only the environment given: no secret of the machine running the test reaches it. */
function run(env: Record<string, string>) {
  const empty = join(home, "empty.env");
  writeFileSync(empty, "");
  return spawnSync(process.execPath, [MAIN], {
    env: { HOME: home, AGORA_ENV_FILE: empty, ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
}

// fails if: the command passes, or runs against anything, without its secrets, or does not say which ones are missing
it("without the secrets, exits with an error naming every variable missing", () => {
  const result = run({});

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  for (const name of [
    "CREDENTIALS_GOOGLE_CLIENT_ID",
    "CREDENTIALS_GOOGLE_CLIENT_SECRET",
    "PROOF_GOOGLE_REFRESH_TOKEN",
    "PROOF_GOOGLE_WRITER_CLIENT_ID",
    "PROOF_GOOGLE_WRITER_CLIENT_SECRET",
    "PROOF_GOOGLE_WRITER_REFRESH_TOKEN",
    "PROOF_NOTION_ACCESS_TOKEN",
    "PROOF_NOTION_WRITER_TOKEN",
    "PROOF_NOTION_ROOT_PAGE_ID",
  ]) {
    expect(result.stderr).toContain(`${name} is missing`);
  }
  expect(result.stderr).toContain("docs/real-sources-proof.md");
});

// fails if: the file outside of git where the founder keeps the tokens, or the checkout's `.env` with the OAuth clients,
// is not read, and the founder is told a secret is missing that is there
it("reads the secrets from the file outside of git and from the checkout's env file", () => {
  const secrets = join(home, "real-sources.env");
  writeFileSync(
    secrets,
    [
      "PROOF_GOOGLE_REFRESH_TOKEN=canary-refresh",
      "PROOF_GOOGLE_WRITER_CLIENT_ID=writer.apps.googleusercontent.com",
      "PROOF_GOOGLE_WRITER_CLIENT_SECRET=canary-writer-secret",
      "PROOF_GOOGLE_WRITER_REFRESH_TOKEN=canary-writer-refresh",
      "PROOF_NOTION_ACCESS_TOKEN=canary-notion",
      "PROOF_NOTION_ROOT_PAGE_ID=1a2b3c4d00014000800000000000beef",
      "",
    ].join("\n"),
  );
  const checkout = join(home, "checkout.env");
  writeFileSync(
    checkout,
    "CREDENTIALS_GOOGLE_CLIENT_ID=agora.apps.googleusercontent.com\nCREDENTIALS_GOOGLE_CLIENT_SECRET=canary\n",
  );

  const result = run({ AGORA_REAL_SOURCES_FILE: secrets, AGORA_ENV_FILE: checkout });

  expect(result.status).toBe(2);
  expect(result.stderr).toContain("PROOF_NOTION_WRITER_TOKEN is missing");
  expect(result.stderr.match(/ is missing/g)).toEqual([" is missing"]);
  expect(result.stderr).not.toContain("canary");
});

// fails if: the founder cannot tell the tokens are all in place without the proof writing to the test accounts, or the
// check calls a service
it("with --check, says every variable is set and calls nothing", () => {
  const secrets = join(home, "real-sources.env");
  writeFileSync(
    secrets,
    [
      "CREDENTIALS_GOOGLE_CLIENT_ID=agora.apps.googleusercontent.com",
      "CREDENTIALS_GOOGLE_CLIENT_SECRET=canary",
      "PROOF_GOOGLE_REFRESH_TOKEN=canary-refresh",
      "PROOF_GOOGLE_WRITER_CLIENT_ID=writer.apps.googleusercontent.com",
      "PROOF_GOOGLE_WRITER_CLIENT_SECRET=canary-writer-secret",
      "PROOF_GOOGLE_WRITER_REFRESH_TOKEN=canary-writer-refresh",
      "PROOF_NOTION_ACCESS_TOKEN=canary-notion",
      "PROOF_NOTION_WRITER_TOKEN=canary-notion-writer",
      "PROOF_NOTION_ROOT_PAGE_ID=1a2b3c4d00014000800000000000beef",
      // Nothing listens here: a call would fail the command.
      "PROOF_NOTION_API_URL=http://127.0.0.1:9",
      "PROOF_GOOGLE_TOKEN_URL=http://127.0.0.1:9/token",
      "",
    ].join("\n"),
  );

  const result = spawnSync(process.execPath, [MAIN, "--check"], {
    env: { HOME: home, AGORA_ENV_FILE: join(home, "none.env"), AGORA_REAL_SOURCES_FILE: secrets },
    encoding: "utf8",
    timeout: 30_000,
  });

  expect(result.status).toBe(0);
  expect(result.stdout).toBe("Every variable of the proof is set. Nothing was called.\n");
  expect(result.stderr).toBe("");
});
