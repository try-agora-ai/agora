import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import type { Secrets } from "./secrets.ts";

// #260: the configuration of the proof against the real Notion and Google Drive, a program of its own, apart from the
// service (`src/config.ts`). Every secret comes from the environment or from env files outside of git
// (docs/real-sources-proof.md); a refusal names the variable, never its value.

export type ProofConfig = {
  notion: {
    url: string;
    /** The Ágora integration's access token: read only, as the Connectors read Notion. */
    accessToken: string;
    /** A token of an internal integration that may write, only to prepare the test content. */
    writerToken: string;
    /** The page shared with both integrations, under which each run writes its content. */
    rootPageId: string;
  };
  google: {
    tokenUrl: string;
    driveUrl: string;
    sheetsUrl: string;
    /** Ágora's own OAuth client and the refresh token it was given, with `drive.readonly`. */
    client: { id: string; secret: string };
    refreshToken: string;
    /** Another OAuth client, with `drive.file` only, and its refresh token: only to prepare the test content. */
    writer: { id: string; secret: string; refreshToken: string };
  };
};

/** The variables that hold the secrets and the test page, in the order a refusal names them. */
const REQUIRED = [
  "CREDENTIALS_GOOGLE_CLIENT_ID",
  "CREDENTIALS_GOOGLE_CLIENT_SECRET",
  "PROOF_GOOGLE_REFRESH_TOKEN",
  "PROOF_GOOGLE_WRITER_CLIENT_ID",
  "PROOF_GOOGLE_WRITER_CLIENT_SECRET",
  "PROOF_GOOGLE_WRITER_REFRESH_TOKEN",
  "PROOF_NOTION_ACCESS_TOKEN",
  "PROOF_NOTION_WRITER_TOKEN",
  "PROOF_NOTION_ROOT_PAGE_ID",
] as const;

type Required = (typeof REQUIRED)[number];

/** The variables that hold a secret: every one but the clients' ids and the page's, which the report tells as `:id`. */
const SECRET: ReadonlySet<Required> = new Set([
  "CREDENTIALS_GOOGLE_CLIENT_SECRET",
  "PROOF_GOOGLE_REFRESH_TOKEN",
  "PROOF_GOOGLE_WRITER_CLIENT_SECRET",
  "PROOF_GOOGLE_WRITER_REFRESH_TOKEN",
  "PROOF_NOTION_ACCESS_TOKEN",
  "PROOF_NOTION_WRITER_TOKEN",
]);

// A Notion id is 32 hexadecimal digits, with hyphens in the API and without them at the end of a page's address.
const NOTION_ID = /([0-9a-f]{8})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{12})$/i;

/**
 * The proof's configuration, or every problem with it at once, each by the variable's name. Each secret read enters
 * `secrets` here, where the command obtains it.
 */
export function readProofConfig(
  env: Record<string, string | undefined>,
  secrets: Secrets,
): { ok: true; config: ProofConfig } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const values: Partial<Record<Required, string>> = {};
  for (const name of REQUIRED) {
    const value = env[name]?.trim();
    if (value === undefined || value === "") problems.push(`${name} is missing`);
    else {
      values[name] = value;
      if (SECRET.has(name)) secrets.add(value);
    }
  }
  const rootPage =
    values.PROOF_NOTION_ROOT_PAGE_ID === undefined ? null : NOTION_ID.exec(values.PROOF_NOTION_ROOT_PAGE_ID);
  if (values.PROOF_NOTION_ROOT_PAGE_ID !== undefined && rootPage === null) {
    problems.push("PROOF_NOTION_ROOT_PAGE_ID is not the id of a Notion page");
  }
  if (problems.length > 0 || rootPage === null) return { ok: false, problems };
  // Every required variable is there from here on.
  const given = (name: Required) => values[name] ?? "";
  const url = (name: string, fallback: string) => env[name]?.trim() || fallback;
  return {
    ok: true,
    config: {
      notion: {
        url: url("PROOF_NOTION_API_URL", "https://api.notion.com"),
        accessToken: given("PROOF_NOTION_ACCESS_TOKEN"),
        writerToken: given("PROOF_NOTION_WRITER_TOKEN"),
        rootPageId: rootPage.slice(1).join("-").toLowerCase(),
      },
      google: {
        tokenUrl: url("PROOF_GOOGLE_TOKEN_URL", "https://oauth2.googleapis.com/token"),
        driveUrl: url("PROOF_GOOGLE_DRIVE_API_URL", "https://www.googleapis.com"),
        sheetsUrl: url("PROOF_GOOGLE_SHEETS_API_URL", "https://sheets.googleapis.com"),
        client: { id: given("CREDENTIALS_GOOGLE_CLIENT_ID"), secret: given("CREDENTIALS_GOOGLE_CLIENT_SECRET") },
        refreshToken: given("PROOF_GOOGLE_REFRESH_TOKEN"),
        writer: {
          id: given("PROOF_GOOGLE_WRITER_CLIENT_ID"),
          secret: given("PROOF_GOOGLE_WRITER_CLIENT_SECRET"),
          refreshToken: given("PROOF_GOOGLE_WRITER_REFRESH_TOKEN"),
        },
      },
    },
  };
}

/**
 * The environment with the variables of `files` (the contents of env files) it lacks: the environment wins, then the
 * first file that gives a value. An empty value counts as none, so an empty line of the repository's `.env` does not
 * hide the secret of the file outside of git.
 */
export function mergeEnvFiles(env: Record<string, string | undefined>, files: string[]): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const source of [env, ...files.map((text) => parseEnv(text))]) {
    for (const [name, value] of Object.entries(source)) {
      if (value !== undefined && value.trim() !== "" && merged[name] === undefined) merged[name] = value;
    }
  }
  return merged;
}

/** The file outside of git where the founder keeps the proof's tokens. */
export const secretsFile = (): string =>
  process.env.AGORA_REAL_SOURCES_FILE ?? join(homedir(), ".config", "agora", "real-sources.env");

/**
 * The proof's variables: the environment's, then the secrets file's, then those of the checkout's `.env`
 * (`AGORA_ENV_FILE`), which holds Ágora's OAuth clients.
 */
export function proofEnv(): Record<string, string> {
  const readIfThere = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  const checkoutEnv = process.env.AGORA_ENV_FILE ?? fileURLToPath(new URL("../../../../.env", import.meta.url));
  return mergeEnvFiles(process.env, [readIfThere(secretsFile()), readIfThere(checkoutEnv)]);
}
