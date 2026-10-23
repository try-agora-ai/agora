import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FakeDrive } from "../testing/fake-drive.ts";
import { ACME, FakeNotion } from "../testing/fake-notion.ts";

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
function run(env: Record<string, string>, args: string[] = []) {
  const empty = join(home, "empty.env");
  writeFileSync(empty, "");
  return spawnSync(process.execPath, [MAIN, ...args], {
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

// fails if: an error the command did not expect, here the one of an option it does not know, is printed raw, with its
// text, its stack or what it carries, instead of a message of the command's own (the reviewer's round 4)
it("an error the command did not expect is told by a message of its own, and nothing of the error", () => {
  const result = run({}, ["--runtimeoptioncanary"]);

  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(
    "The command stopped on an error it did not expect. Nothing of the error is told, as it may hold a secret.\n",
  );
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

/**
 * A token endpoint that renews any refresh token: into `answers[client_id]`, the access token of each client, in an
 * answer of `contentType`, with the fields of `extra`.
 */
async function startTokenEndpoint(
  answers: Record<string, unknown>,
  options: { contentType?: string; extra?: Record<string, unknown> } = {},
) {
  const { contentType = "application/json", extra = {} } = options;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    const token = answers[form.get("client_id") ?? ""];
    if (token === undefined) {
      response.writeHead(401, { "content-type": "application/json" }).end('{"error":"invalid_client"}');
      return;
    }
    response
      .writeHead(200, { "content-type": contentType })
      .end(JSON.stringify({ access_token: token, expires_in: 3599, token_type: "Bearer", ...extra }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("not listening on a TCP port");
  return {
    url: `http://127.0.0.1:${address.port}/token`,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** The secrets file of a run against the fakes at `urls`, with Ágora's OAuth client secret `clientSecret`. */
function writeSecrets(
  urls: { notion: string; oauth: string; drive: string },
  clientSecret = "agora-client-secret",
): string {
  const secrets = join(home, "real-sources.env");
  writeFileSync(
    secrets,
    [
      "CREDENTIALS_GOOGLE_CLIENT_ID=agora.apps.googleusercontent.com",
      `CREDENTIALS_GOOGLE_CLIENT_SECRET=${clientSecret}`,
      "PROOF_GOOGLE_REFRESH_TOKEN=1//agora-refresh",
      "PROOF_GOOGLE_WRITER_CLIENT_ID=writer.apps.googleusercontent.com",
      "PROOF_GOOGLE_WRITER_CLIENT_SECRET=writer-client-secret",
      "PROOF_GOOGLE_WRITER_REFRESH_TOKEN=1//writer-refresh",
      "PROOF_NOTION_ACCESS_TOKEN=secret_agora-notion",
      "PROOF_NOTION_WRITER_TOKEN=secret_notion-writer",
      `PROOF_NOTION_ROOT_PAGE_ID=${ACME.handbook}`,
      `PROOF_NOTION_API_URL=${urls.notion}`,
      `PROOF_GOOGLE_TOKEN_URL=${urls.oauth}`,
      `PROOF_GOOGLE_DRIVE_API_URL=${urls.drive}`,
      `PROOF_GOOGLE_SHEETS_API_URL=${urls.drive}`,
      "",
    ].join("\n"),
  );
  return secrets;
}

// fails if: a token the command obtains while it runs, here the access token Google renews for the Drive writer, reaches
// the report in part or whole (the reviewer's case, round 2: `Bearer :secret writersecondlinecanary` in the report)
it("the report holds no part of the token Google renews for the Drive writer", async () => {
  const notion = await new FakeNotion({ token: "secret_agora-notion" }).start();
  const drive = await new FakeDrive({ token: "ya29.agora-drive" }).start();
  const oauth = await startTokenEndpoint({
    "agora.apps.googleusercontent.com": "ya29.agora-drive",
    "writer.apps.googleusercontent.com": "ya29.syntheticwriterfirst\nwritersecondlinecanary",
  });
  try {
    const secrets = writeSecrets({ notion: notion.url, oauth: oauth.url, drive: drive.url });
    // Asynchronous, since the fakes answer the command from this process.
    const command = spawn(process.execPath, [MAIN], {
      env: { HOME: home, AGORA_ENV_FILE: join(home, "none.env"), AGORA_REAL_SOURCES_FILE: secrets },
    });
    let stdout = "";
    command.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    const [status] = await once(command, "exit");

    expect(status).toBe(1);
    expect(stdout).toContain("is an invalid header value");
    expect(stdout).not.toContain("syntheticwriterfirst");
    expect(stdout).not.toContain("canary");
  } finally {
    oauth.close();
    await Promise.all([notion.close(), drive.close()]);
  }
}, 120_000);

// fails if: a value of a header the service sent reaches stdout or the `--report` file (the reviewer's round 3:
// `$: text/runtimeheadercanary` in both)
it("neither stdout nor the report file holds a value of a header the token endpoint sent", async () => {
  const notion = await new FakeNotion({ token: "secret_agora-notion" }).start();
  const drive = await new FakeDrive({ token: "ya29.agora-drive" }).start();
  const oauth = await startTokenEndpoint(
    { "agora.apps.googleusercontent.com": "ya29.agora-drive", "writer.apps.googleusercontent.com": "ya29.writer" },
    { contentType: "text/runtimeheadercanary" },
  );
  try {
    const secrets = writeSecrets({ notion: notion.url, oauth: oauth.url, drive: drive.url });
    const report = join(home, "report.md");
    const command = spawn(process.execPath, [MAIN, "--report", report], {
      env: { HOME: home, AGORA_ENV_FILE: join(home, "none.env"), AGORA_REAL_SOURCES_FILE: secrets },
    });
    let stdout = "";
    command.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    await once(command, "exit");

    expect(stdout).toContain("### Google token");
    expect(readFileSync(report, "utf8")).toBe(stdout);
    expect(stdout).not.toContain("runtimeheadercanary");
  } finally {
    oauth.close();
    await Promise.all([notion.close(), drive.close()]);
  }
}, 120_000);

// fails if: the report goes through the cleaning of free text, which takes `access_token: number` for a credential and
// eats the type and the next field (the reviewer's round 4: `access_token: :secret boolean` in stdout and the file)
it("the report tells each field the real side answered with its type, in stdout and in the file", async () => {
  const notion = await new FakeNotion({ token: "secret_agora-notion" }).start();
  const drive = await new FakeDrive({ token: "ya29.agora-drive" }).start();
  const oauth = await startTokenEndpoint(
    { "agora.apps.googleusercontent.com": 42, "writer.apps.googleusercontent.com": "ya29.writer" },
    { extra: { refresh_token: false } },
  );
  try {
    const secrets = writeSecrets({ notion: notion.url, oauth: oauth.url, drive: drive.url });
    const report = join(home, "report.md");
    const command = spawn(process.execPath, [MAIN, "--report", report], {
      env: { HOME: home, AGORA_ENV_FILE: join(home, "none.env"), AGORA_REAL_SOURCES_FILE: secrets },
    });
    let stdout = "";
    command.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    const [status] = await once(command, "exit");

    expect(status).toBe(1);
    expect(stdout).toContain("| `POST /token 200` | `access_token: number`<br>`refresh_token: boolean` |");
    expect(readFileSync(report, "utf8")).toBe(stdout);
  } finally {
    oauth.close();
    await Promise.all([notion.close(), drive.close()]);
  }
}, 120_000);

// fails if: a name of a field the provider answers, here the client secret echoed as a key, reaches stdout or the
// `--report` file (the reviewer's round 5: `registeredclientcanary: boolean` in both)
it("a field the fakes never answered is told without its name, in stdout and in the file", async () => {
  const notion = await new FakeNotion({ token: "secret_agora-notion" }).start();
  const drive = await new FakeDrive({ token: "ya29.agora-drive" }).start();
  const oauth = await startTokenEndpoint(
    { "agora.apps.googleusercontent.com": 42, "writer.apps.googleusercontent.com": "ya29.writer" },
    { extra: { refresh_token: false, registeredclientcanary: true } },
  );
  try {
    const secrets = writeSecrets({ notion: notion.url, oauth: oauth.url, drive: drive.url }, "registeredclientcanary");
    const report = join(home, "report.md");
    const command = spawn(process.execPath, [MAIN, "--report", report], {
      env: { HOME: home, AGORA_ENV_FILE: join(home, "none.env"), AGORA_REAL_SOURCES_FILE: secrets },
    });
    let stdout = "";
    command.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    const [status] = await once(command, "exit");

    expect(status).toBe(1);
    expect(stdout).toContain(
      "| `POST /token 200` | `access_token: number`<br>`refresh_token: boolean`<br>1 field only the real service has, at `$` |",
    );
    expect(readFileSync(report, "utf8")).toBe(stdout);
    expect(stdout).not.toContain("canary");
  } finally {
    oauth.close();
    await Promise.all([notion.close(), drive.close()]);
  }
}, 120_000);
