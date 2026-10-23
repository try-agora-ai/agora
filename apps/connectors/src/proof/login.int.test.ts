import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

// #260: `bun run proof:login` as the founder runs it, in a process of its own, with the provider at the edge of the
// network: the browser's return is a call of the test's.

const LOGIN = fileURLToPath(new URL("./login.ts", import.meta.url));

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "agora-proof-login-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

// fails if: the login's terminal tells the provider's own text of a refusal, here a token and an error that holds it
// (the reviewer's round 3: `The provider refused the code: 400 invalid_grant runtimecanarysecret.` on stderr)
it("a refused code is told on the terminal by its status, without the provider's text", async () => {
  const oauth = createServer((_request, response) => {
    response
      .writeHead(400, { "content-type": "application/json" })
      .end(JSON.stringify({ access_token: "runtimecanarysecret", error: "invalid_grant runtimecanarysecret" }));
  });
  oauth.listen(0, "127.0.0.1");
  await once(oauth, "listening");
  const address = oauth.address();
  if (address === null || typeof address === "string") throw new Error("not listening on a TCP port");
  const secrets = join(home, "real-sources.env");
  const before = [
    "PROOF_GOOGLE_WRITER_CLIENT_ID=writer.apps.googleusercontent.com",
    "PROOF_GOOGLE_WRITER_CLIENT_SECRET=writer-client-secret",
    `PROOF_GOOGLE_TOKEN_URL=http://127.0.0.1:${address.port}/token`,
    "",
  ].join("\n");
  writeFileSync(secrets, before);
  try {
    const command = spawn(process.execPath, [LOGIN, "google-writer"], {
      env: { HOME: home, AGORA_ENV_FILE: join(home, "none.env"), AGORA_REAL_SOURCES_FILE: secrets },
    });
    let stdout = "";
    let stderr = "";
    command.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const consent = await new Promise<URL>((resolve) => {
      command.stdout.on("data", (chunk) => {
        stdout += chunk;
        const line = stdout.split("\n").find((each) => each.startsWith("https://"));
        if (line !== undefined && stdout.includes("Waiting")) resolve(new URL(line));
      });
    });
    const back = new URL(consent.searchParams.get("redirect_uri") ?? "");
    back.searchParams.set("state", consent.searchParams.get("state") ?? "");
    back.searchParams.set("code", "the-code");

    const browser = await fetch(back);
    const [status] = await once(command, "exit");

    expect(browser.status).toBe(502);
    expect(status).toBe(2);
    expect(stderr).toBe("The provider refused the code: 400, no known OAuth code.\n");
    expect(stdout).not.toContain("canary");
    expect(readFileSync(secrets, "utf8")).toBe(before);
  } finally {
    oauth.closeAllConnections();
    oauth.close();
  }
});
