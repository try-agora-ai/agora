import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/** Runs the real journey fixture against a deliberately broken local source, without starting the product stack. */
async function runJourneys() {
  const directory = execFileSync("/usr/bin/mktemp", ["-d"], { encoding: "utf8" }).trim();
  const apiLogFile = join(directory, "api.log");
  const connectorsLogFile = join(directory, "connectors.log");
  const log = (status: number, requestId: string) =>
    `${JSON.stringify({
      path: "/library/connections/:connectionId/roots",
      status,
      requestId,
      trace_id: requestId === "failed-read" ? "a".repeat(32) : "b".repeat(32),
      authorization: "secret-canary",
      text: "message-canary",
    })}\n`;
  await writeFile(apiLogFile, `${JSON.stringify({ trace_id: "a".repeat(32), msg: "before-test-api-canary á" })}\n`);
  await writeFile(
    connectorsLogFile,
    `${JSON.stringify({ root_trace_id: "a".repeat(32), msg: "before-test-connectors-canary á" })}\n`,
  );
  let calls = 0;
  const firstFailure = Promise.withResolvers<void>();
  const server = createServer(async (request, response) => {
    if (request.url === "/barrier") {
      await firstFailure.promise;
      response.end("ready");
      return;
    }
    if (request.url?.endsWith("/roots")) {
      calls += 1;
      const failed = calls === 1;
      await appendFile(apiLogFile, log(failed ? 500 : 200, failed ? "failed-read" : "successful-read"));
      if (failed) {
        await appendFile(
          connectorsLogFile,
          `${JSON.stringify({ root_trace_id: "a".repeat(32), status: 503, token: "secret-canary" })}\n`,
        );
        // The browser loses the response, while the server still records its internal error.
        firstFailure.resolve();
        return;
      }
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "successful-read" });
      response.end(JSON.stringify({ roots: [{ title: "page-canary", kind: "page", selected: false }] }));
      return;
    }
    response.end('<button>Alice</button><nav aria-label="Sidebar">Sidebar</nav>');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    await writeFile(join(directory, "package.json"), JSON.stringify({ type: "module" }));
    await writeFile(
      join(directory, "playwright.config.ts"),
      `export default { testDir: '.', workers: 1, retries: 0, reporter: 'json', outputDir: './results' };`,
    );
    const fixture = fileURLToPath(new URL("./collaboration.ts", import.meta.url));
    const config = fileURLToPath(new URL("./config.ts", import.meta.url));
    const imports = `import { test } from ${JSON.stringify(fixture)};
      import { shareStack } from ${JSON.stringify(config)};
      shareStack(${JSON.stringify({ webUrl: `http://127.0.0.1:${address.port}`, apiLogFile, connectorsLogFile })});`;
    await writeFile(
      join(directory, "a-source.spec.ts"),
      `${imports}
      test('source reading', async ({ signIn }) => {
        const { page } = await signIn('Alice');
        await page.evaluate(async () => {
          const controller = new AbortController();
          const first = fetch('/api/library/connections/connection_test/roots', { signal: controller.signal }).catch(() => undefined);
          await fetch('/barrier');
          controller.abort();
          await first;
          await fetch('/api/library/connections/connection_test/roots');
        });
      });`,
    );
    await writeFile(
      join(directory, "b-unrelated.spec.ts"),
      `${imports}
      test('unrelated journey', async ({ signIn }) => { await signIn('Alice'); });`,
    );
    const child = spawn(process.execPath, [
      fileURLToPath(import.meta.resolve("@playwright/test/cli")),
      "test",
      "-c",
      join(directory, "playwright.config.ts"),
    ]);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const [exitCode] = await once(child, "close");
    assert.ok(stdout.startsWith("{"), stderr || stdout);
    const report = JSON.parse(stdout);
    assert.equal(report.suites.length, 2, JSON.stringify(report.errors));
    const results = report.suites.map(
      (suite: {
        specs: Array<{
          tests: Array<{
            results: Array<{ status: string; attachments: Array<{ name: string; path?: string; body?: string }> }>;
          }>;
        }>;
      }) => suite.specs[0]?.tests[0]?.results[0],
    );
    const attachments = await Promise.all(
      results[0].attachments
        .filter((attachment: { name: string }) => attachment.name === "source-root-diagnostics")
        .map(async (attachment: { path?: string; body?: string }) =>
          JSON.parse(
            attachment.path
              ? await readFile(attachment.path, "utf8")
              : Buffer.from(attachment.body ?? "", "base64").toString("utf8"),
          ),
        ),
    );
    return { exitCode, results, attachments, errors: report.errors };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}

// fails if: a canceled first 500 followed by a successful tree fails without attaching to the originating test
test("an internal roots error attaches its diagnostic to the test that made the request", async () => {
  const { exitCode, results, attachments, errors } = await runJourneys();
  assert.equal(exitCode, 1);
  assert.equal(results[0].status, "failed");
  assert.equal(attachments.length, 1, "The failed source test must carry its diagnostic");
  assert.equal(attachments[0].api[0].status, 500);
  assert.equal(attachments[0].api[0].requestId, "failed-read");
  assert.equal(attachments[0].api[0].trace_id, "a".repeat(32));
  assert.equal(attachments[0].connectors[0].status, 503);
  assert.equal(attachments[0].responses[0].status, 200);
  assert.equal(attachments[0].responses[1].failure, "request_failed");
  assert.doesNotMatch(
    JSON.stringify(attachments),
    /secret-canary|message-canary|page-canary|authorization|before-test-/,
  );
  assert.deepEqual(errors, []);
});

// fails if: the server error from one spec is checked again during the next test's teardown
test("a roots error in an earlier spec does not fail the next journey", async () => {
  const { results } = await runJourneys();
  assert.equal(results[1].status, "passed", "Only the originating test must fail");
  assert.deepEqual(results[1].attachments, []);
});
