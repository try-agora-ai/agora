import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { NOTION_VERSION } from "../testing/fake-notion.ts";
import { proofEnv, readProofConfig } from "./config.ts";
import { createDriveWriter } from "./drive-writer.ts";
import { startFakeSide } from "./fake-side.ts";
import { createNotionWriter } from "./notion-writer.ts";
import { emit, stopOnAnyError } from "./output.ts";
import { renderReport } from "./report.ts";
import { runProof } from "./run.ts";
import { Secrets } from "./secrets.ts";

// #260: `bun run proof:sources [--report <file>] [--check]`, the proof of the connectors against the real Notion and Google
// Drive, apart from `bun run verify` and the CI. Exits 0 when it passes, 1 when it fails, 2 when a secret is missing.
// With `--check`, it only says whether every variable is set, and calls nothing.
// The secrets come from the environment, then from the file outside of git where the founder keeps the tokens
// (`AGORA_REAL_SOURCES_FILE`, by default ~/.config/agora/real-sources.env), then from the checkout's `.env`
// (`AGORA_ENV_FILE`), which holds Ágora's OAuth clients. docs/real-sources-proof.md tells how to get them.

// Notion's search and Drive's changes show a write a while after it: each check waits up to two minutes.
const POLL = { attempts: 24, waitMs: 5_000 };

// Every secret of the real side, read from the configuration or obtained from a token endpoint while the command runs;
// everything the command writes goes out by `emit`, cleaned of them, an error nobody caught too.
const secrets = new Secrets();
stopOnAnyError(secrets);
const { values } = parseArgs({ options: { report: { type: "string" }, check: { type: "boolean" } } });
const config = readProofConfig(proofEnv(), secrets);
if (!config.ok) {
  emit(
    secrets,
    "stderr",
    [
      "The proof against the real Notion and Google Drive cannot run:",
      ...config.problems.map((problem) => `  - ${problem}`),
      "How to get each one, once: docs/real-sources-proof.md",
      "",
    ].join("\n"),
  );
  process.exit(2);
}

if (values.check) {
  emit(secrets, "stdout", "Every variable of the proof is set. Nothing was called.\n");
  process.exit(0);
}

const { notion, google } = config.config;
const recorded = await startFakeSide();
try {
  const result = await runProof({
    runId: randomUUID().slice(0, 8),
    poll: POLL,
    recorded: recorded.side,
    real: {
      notion: {
        url: notion.url,
        token: notion.accessToken,
        minIntervalMs: 350,
        writer: createNotionWriter({
          url: notion.url,
          version: NOTION_VERSION,
          token: notion.writerToken,
          rootPageId: notion.rootPageId,
        }),
      },
      google: {
        tokenUrl: google.tokenUrl,
        client: google.client,
        refreshToken: google.refreshToken,
        driveUrl: google.driveUrl,
        sheetsUrl: google.sheetsUrl,
        minIntervalMs: { drive: 100, sheets: 1_000 },
        writer: createDriveWriter({
          tokenUrl: google.tokenUrl,
          driveUrl: google.driveUrl,
          client: { id: google.writer.id, secret: google.writer.secret },
          refreshToken: google.writer.refreshToken,
          secrets,
        }),
      },
      secrets,
    },
  });
  const report = renderReport(result, { date: new Date().toISOString().slice(0, 10), secrets });
  emit(secrets, "stdout", report);
  if (values.report !== undefined) emit(secrets, { file: values.report }, report);
  process.exitCode = result.ok ? 0 : 1;
} finally {
  await recorded.close();
}
