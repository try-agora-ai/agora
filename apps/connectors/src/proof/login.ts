import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { proofEnv, secretsFile } from "./config.ts";
import { authorizationUrl, exchangeCode, type LoginProvider, SAVED_AS, withVariable } from "./oauth-login.ts";
import { Secrets } from "./secrets.ts";

// #260: `bun run proof:login <google|google-writer|notion>`, run once per token by the founder, at the browser where
// the test account is signed in (docs/real-sources-proof.md). It prints the address of the consent screen, takes the
// code the provider sends back to the redirect, exchanges it, and saves the token to the file outside of git. It never
// prints a token.

// The redirect registered in the Ágora's Google client and Notion integration (#239); the writer's client is a desktop
// one, which takes any port of the loopback.
const AGORA_REDIRECT = { port: 5173, path: "/api/library/connections/callback" };
const WAIT_MS = 10 * 60_000;

const CLIENTS: Record<LoginProvider, { id: string; secret: string; account: string }> = {
  google: { id: "CREDENTIALS_GOOGLE_CLIENT_ID", secret: "CREDENTIALS_GOOGLE_CLIENT_SECRET", account: "Google" },
  "google-writer": {
    id: "PROOF_GOOGLE_WRITER_CLIENT_ID",
    secret: "PROOF_GOOGLE_WRITER_CLIENT_SECRET",
    account: "Google",
  },
  notion: { id: "CREDENTIALS_NOTION_CLIENT_ID", secret: "CREDENTIALS_NOTION_CLIENT_SECRET", account: "Notion" },
};

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const isProvider = (value: string | undefined): value is LoginProvider =>
  value === "google" || value === "google-writer" || value === "notion";

const provider = process.argv[2];
if (!isProvider(provider)) {
  fail("Usage: bun run proof:login <google|google-writer|notion> (docs/real-sources-proof.md)");
}
const which: LoginProvider = provider;
const env = proofEnv();
const names = CLIENTS[which];
const missing = [names.id, names.secret].filter((name) => !env[name]);
if (missing.length > 0) {
  fail(
    `The login cannot start: ${missing.map((name) => `${name} is missing`).join(", ")}. See docs/real-sources-proof.md`,
  );
}
const client = { id: env[names.id] ?? "", secret: env[names.secret] ?? "" };
// The login prints no secret; the token it is given is registered all the same, as every token answer is (`fetchToken`).
const secrets = new Secrets([client.secret]);
const state = randomBytes(24).toString("base64url");

const server = createServer();
if (which === "google-writer") server.listen(0, "127.0.0.1");
else server.listen(AGORA_REDIRECT.port);
await once(server, "listening").catch(() =>
  fail(`Port ${AGORA_REDIRECT.port} is taken: stop the web server of the Ágora (bun run dev) and run this again.`),
);
const address = server.address();
const port = address !== null && typeof address === "object" ? address.port : 0;
const redirectUri =
  which === "google-writer" ? `http://127.0.0.1:${port}/` : `http://localhost:${port}${AGORA_REDIRECT.path}`;

process.stdout.write(
  [
    `Open this address in the browser signed in to the test ${names.account} account, and accept:`,
    "",
    authorizationUrl(which, { client, redirectUri, state }),
    "",
    `Waiting for the provider to send the browser back to ${redirectUri} ...`,
    "",
  ].join("\n"),
);

const timer = setTimeout(() => fail("No answer in 10 minutes: run this again."), WAIT_MS);
server.on("request", async (request, response) => {
  const url = new URL(request.url ?? "/", redirectUri);
  if (url.pathname !== new URL(redirectUri).pathname) {
    response.writeHead(404).end();
    return;
  }
  const answer = (status: number, text: string) =>
    response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(`${text}\n`);
  if (url.searchParams.get("state") !== state) {
    answer(400, "This answer is not for this login.");
    return;
  }
  const code = url.searchParams.get("code");
  if (code === null) {
    answer(400, `The provider did not authorize: ${url.searchParams.get("error") ?? "no code"}.`);
    fail(`The provider did not authorize: ${url.searchParams.get("error") ?? "no code"}.`);
    return;
  }
  const exchanged = await exchangeCode(which, { client, redirectUri, code, secrets });
  if (!exchanged.ok) {
    answer(502, "The exchange of the code failed; see the terminal.");
    fail(`The provider refused the code: ${exchanged.problem}.`);
    return;
  }
  const file = secretsFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(
    file,
    withVariable(existsSync(file) ? readFileSync(file, "utf8") : "", SAVED_AS[which], exchanged.token),
    {
      mode: 0o600,
    },
  );
  chmodSync(file, 0o600);
  answer(200, "Done: the token is saved on this machine. You can close this tab.");
  process.stdout.write(`Saved ${SAVED_AS[which]} to ${file}.\n`);
  clearTimeout(timer);
  server.close();
  server.closeAllConnections();
});
