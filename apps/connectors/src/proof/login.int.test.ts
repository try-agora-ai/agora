import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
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

/** An endpoint at `answer`'s mercy, on a port of its own: `url` is its token endpoint. */
async function listen(server: ReturnType<typeof createServer> | ReturnType<typeof createTcpServer>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("not listening on a TCP port");
  return `http://127.0.0.1:${address.port}/token`;
}

/**
 * Runs `proof:login google-writer` with the writer's client, the token endpoint at `tokenUrl`, and the tokens file at
 * `secretsFile`; plays the browser's return with a code, and gives what the founder would see.
 */
async function login(tokenUrl: string, secretsFile: string, nodeOptions: string[] = []) {
  const checkout = join(home, "checkout.env");
  writeFileSync(
    checkout,
    [
      "PROOF_GOOGLE_WRITER_CLIENT_ID=writer.apps.googleusercontent.com",
      "PROOF_GOOGLE_WRITER_CLIENT_SECRET=registeredclientcanary",
      `PROOF_GOOGLE_TOKEN_URL=${tokenUrl}`,
      "",
    ].join("\n"),
  );
  const command = spawn(process.execPath, [...nodeOptions, LOGIN, "google-writer"], {
    env: { HOME: home, AGORA_ENV_FILE: checkout, AGORA_REAL_SOURCES_FILE: secretsFile },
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

  const exit = once(command, "exit");
  const browser = await fetch(back).then(
    (response) => response.status,
    () => "no answer",
  );
  const [status] = await exit;
  return { browser, status, stdout, stderr };
}

// fails if: the login's terminal tells the provider's own text of a refusal, here a token and an error that holds it
// (the reviewer's round 3: `The provider refused the code: 400 invalid_grant runtimecanarysecret.` on stderr)
it("a refused code is told on the terminal by its status, without the provider's text", async () => {
  const oauth = createServer((_request, response) => {
    response
      .writeHead(400, { "content-type": "application/json" })
      .end(JSON.stringify({ access_token: "runtimecanarysecret", error: "invalid_grant runtimecanarysecret" }));
  });
  const secrets = join(home, "real-sources.env");
  writeFileSync(secrets, "PROOF_NOTION_ROOT_PAGE_ID=abc\n");
  try {
    const seen = await login(await listen(oauth), secrets);

    expect(seen.browser).toBe(502);
    expect(seen.status).toBe(2);
    expect(seen.stderr).toBe("The provider refused the code: 400, no known OAuth code.\n");
    expect(seen.stdout).not.toContain("canary");
    expect(readFileSync(secrets, "utf8")).toBe("PROOF_NOTION_ROOT_PAGE_ID=abc\n");
  } finally {
    oauth.closeAllConnections();
    oauth.close();
  }
});

// fails if: the HTTP client's error escapes the login and is printed raw, with the answer's headers in its `cause`,
// the client's secret already registered among them (the reviewer's round 4)
it("a token endpoint whose answer breaks is told as not answering, without its headers", async () => {
  const oauth = createTcpServer((socket) => {
    socket.once("data", () => {
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: runtimeheadercanary\r\nX-Echo: registeredclientcanary\r\n\r\n{}");
    });
  });
  try {
    const seen = await login(await listen(oauth), join(home, "real-sources.env"));

    expect(seen.browser).toBe(502);
    expect(seen.status).toBe(2);
    expect(seen.stderr).toBe("The provider refused the code: the token endpoint did not answer.\n");
    expect(seen.stdout).not.toContain("canary");
  } finally {
    oauth.close();
  }
});

// fails if: an error the login did not expect, here the tokens file it cannot write, rejected in the handling of the
// browser's return, is printed raw, with its text, its stack or what it carries, instead of a message of the login's
// own; even where Node only warns of a rejection nobody handled, printing it whole
it("an error the login did not expect is told by a message of its own, and nothing of the error", async () => {
  const oauth = createServer((_request, response) => {
    response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ access_token: "ya29.accesscanary", refresh_token: "1//refreshcanary" }));
  });
  // A file where the tokens file's folder should be: saving the token fails.
  writeFileSync(join(home, "not-a-folder"), "");
  try {
    const seen = await login(await listen(oauth), join(home, "not-a-folder", "real-sources.env"), [
      "--unhandled-rejections=warn",
    ]);

    expect(seen.status).toBe(1);
    expect(seen.stderr).toBe(
      "The command stopped on an error it did not expect. Nothing of the error is told, as it may hold a secret.\n",
    );
    expect(seen.stdout).not.toContain("canary");
  } finally {
    oauth.closeAllConnections();
    oauth.close();
  }
});
