import { expect, it } from "vitest";
import { mergeEnvFiles, readProofConfig } from "./config.ts";

const complete = {
  CREDENTIALS_GOOGLE_CLIENT_ID: "agora-client.apps.googleusercontent.com",
  CREDENTIALS_GOOGLE_CLIENT_SECRET: "canary-google-client-secret",
  PROOF_GOOGLE_REFRESH_TOKEN: "canary-google-refresh-token",
  PROOF_GOOGLE_WRITER_CLIENT_ID: "writer-client.apps.googleusercontent.com",
  PROOF_GOOGLE_WRITER_CLIENT_SECRET: "canary-writer-client-secret",
  PROOF_GOOGLE_WRITER_REFRESH_TOKEN: "canary-writer-refresh-token",
  PROOF_NOTION_ACCESS_TOKEN: "canary-notion-access-token",
  PROOF_NOTION_WRITER_TOKEN: "canary-notion-writer-token",
  PROOF_NOTION_ROOT_PAGE_ID: "1a2b3c4d00014000800000000000beef",
};

// fails if: the proof runs, or passes, without a secret, or names the missing ones in some other way than by variable
it("names every missing variable, and only them", () => {
  const {
    PROOF_GOOGLE_REFRESH_TOKEN: _google,
    PROOF_NOTION_WRITER_TOKEN: _writer,
    PROOF_NOTION_ROOT_PAGE_ID: _root,
    ...rest
  } = complete;

  expect(readProofConfig(rest)).toEqual({
    ok: false,
    problems: [
      "PROOF_GOOGLE_REFRESH_TOKEN is missing",
      "PROOF_NOTION_WRITER_TOKEN is missing",
      "PROOF_NOTION_ROOT_PAGE_ID is missing",
    ],
  });
});

// fails if: an empty line of an env file (`PROOF_NOTION_ACCESS_TOKEN=`) counts as a secret given
it("an empty variable is missing", () => {
  const result = readProofConfig({ ...complete, PROOF_NOTION_ACCESS_TOKEN: "  " });

  expect(result).toEqual({ ok: false, problems: ["PROOF_NOTION_ACCESS_TOKEN is missing"] });
});

// fails if: a malformed page id goes to Notion, or the refusal prints the value instead of the variable's name
it("a root page that is no Notion id is refused by the variable's name", () => {
  const result = readProofConfig({ ...complete, PROOF_NOTION_ROOT_PAGE_ID: "Prova-de-contrato" });

  expect(result).toEqual({ ok: false, problems: ["PROOF_NOTION_ROOT_PAGE_ID is not the id of a Notion page"] });
  expect(JSON.stringify(result)).not.toContain("Prova-de-contrato");
});

// fails if: the id copied from a page's address (32 digits, no hyphens) is not the one Notion's API takes
it("takes the root page's id as Notion's address shows it", () => {
  const result = readProofConfig({ ...complete, PROOF_NOTION_ROOT_PAGE_ID: "Prova-1a2b3c4d00014000800000000000beef" });

  expect(result.ok && result.config.notion.rootPageId).toBe("1a2b3c4d-0001-4000-8000-00000000beef");
});

// fails if: the proof talks to anything but the real services when nothing else is configured
it("talks to Notion's and Google's own servers by default", () => {
  const result = readProofConfig(complete);

  expect(result.ok && result.config.notion.url).toBe("https://api.notion.com");
  expect(result.ok && result.config.google.tokenUrl).toBe("https://oauth2.googleapis.com/token");
  expect(result.ok && result.config.google.driveUrl).toBe("https://www.googleapis.com");
  expect(result.ok && result.config.google.sheetsUrl).toBe("https://sheets.googleapis.com");
});

// fails if: a file read later overrides the environment or an earlier file, or an empty line hides a later value
it("the environment wins over the files, and the first file over the next", () => {
  const merged = mergeEnvFiles({ A: "from the environment", B: "" }, [
    "A=from the first file\nB=\nC=from the first file\n",
    "B=from the second file\nC=from the second file\nD=from the second file\n",
  ]);

  expect(merged).toEqual({
    A: "from the environment",
    B: "from the second file",
    C: "from the first file",
    D: "from the second file",
  });
});
