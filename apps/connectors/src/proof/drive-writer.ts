import { randomUUID } from "node:crypto";
import { driveNodeId } from "../drive/read.ts";
import { refreshGoogleToken } from "./google-token.ts";
import type { Secrets } from "./secrets.ts";
import { routeOf } from "./shape.ts";
import type { DriveWriter } from "./writers.ts";

// #260: the writer of the test content on the real Google Drive, with an OAuth client of its own whose only scope is
// `drive.file`: it sees and changes only the files it created (docs/real-sources-proof.md). The Ágora's own client
// only reads (`drive.readonly`); it never writes here. Each run creates, at the top of the account's My Drive, a
// folder with a file of each type the Library reads and one it skips, and deletes the folder for good at its end.

const MIN_INTERVAL_MS = 100;
const MAX_RATE_LIMIT_WAITS = 5;
const TIMEOUT_MS = 30_000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const FOLDER = "application/vnd.google-apps.folder";
const DOC = "application/vnd.google-apps.document";

// Synthetic content, written by the proof. The PDF holds one line of text; the DOCX and the PPTX are not archives
// Office opens: Drive keeps them by the type they were given, and the proof extracts their text with the fake Core.
function pdf(line: string): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${line.length + 30} >>\nstream\nBT /F1 12 Tf 10 50 Td (${line}) Tj ET\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

// A PNG of one transparent pixel: a type the Library skips.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

export function createDriveWriter(options: {
  tokenUrl: string;
  driveUrl: string;
  client: { id: string; secret: string };
  refreshToken: string;
  /** Where the access token the writer renews is registered (`fetchToken`). */
  secrets: Secrets;
}): DriveWriter {
  const base = options.driveUrl.replace(/\/+$/, "");
  let token: string | undefined;
  let nextSlot = 0;
  let runFolderId: string | undefined;

  async function accessToken(): Promise<string> {
    if (token !== undefined) return token;
    const renewed = await refreshGoogleToken({
      url: options.tokenUrl,
      client: options.client,
      refreshToken: options.refreshToken,
      secrets: options.secrets,
    });
    if (!renewed.ok) throw new Error(`The writer's token: ${renewed.problem}`);
    token = renewed.accessToken;
    return token;
  }

  async function call(
    method: "POST" | "PATCH" | "DELETE",
    path: string,
    body?: { type: string; bytes: Buffer | string },
  ): Promise<Record<string, unknown>> {
    for (let waits = 0; ; waits++) {
      const wait = nextSlot - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      nextSlot = Date.now() + MIN_INTERVAL_MS;
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${await accessToken()}`,
          ...(body === undefined ? {} : { "content-type": body.type }),
        },
        ...(body === undefined ? {} : { body: body.bytes }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const json: unknown = await response.json().catch(() => null);
      const answer = isRecord(json) ? json : {};
      if (response.ok) return answer;
      if ((response.status === 429 || response.status === 403) && waits < MAX_RATE_LIMIT_WAITS) {
        const reason = JSON.stringify(answer.error ?? "");
        if (response.status === 429 || /rateLimitExceeded/.test(reason)) {
          await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** waits));
          continue;
        }
      }
      // By route and status: neither the token nor an id goes to the report.
      throw new Error(`Google refused the writer's ${routeOf(method, path)}: ${response.status}`);
    }
  }

  const idOf = (answer: Record<string, unknown>) => {
    if (typeof answer.id !== "string") throw new Error("Google answered the writer without an id");
    return answer.id;
  };

  /** A file with its metadata and its content in one call (`uploadType=multipart`); a folder or an empty file without. */
  async function create(metadata: Record<string, unknown>, content?: { type: string; bytes: Buffer | string }) {
    if (content === undefined) {
      return idOf(
        await call("POST", "/drive/v3/files?fields=id", { type: "application/json", bytes: JSON.stringify(metadata) }),
      );
    }
    const boundary = `agora-proof-${randomUUID()}`;
    const bytes = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
      ),
      Buffer.from(`--${boundary}\r\ncontent-type: ${content.type}\r\n\r\n`),
      Buffer.from(content.bytes),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return idOf(
      await call("POST", "/upload/drive/v3/files?uploadType=multipart&fields=id", {
        type: `multipart/related; boundary=${boundary}`,
        bytes,
      }),
    );
  }

  return {
    async setUp(runId) {
      const name = `agora-proof-${runId}`;
      const folder = await create({ name, mimeType: FOLDER });
      runFolderId = folder;
      const inFolder = (fileName: string, mimeType?: string) => ({
        name: fileName,
        parents: [folder],
        ...(mimeType === undefined ? {} : { mimeType }),
      });
      const subfolder = await create({ name: `${name} subfolder`, mimeType: FOLDER, parents: [folder] });
      const files = {
        doc: await create(inFolder("Proof Doc", DOC), { type: "text/markdown", bytes: "# Agora proof\n\nA Doc.\n" }),
        sheet: await create(inFolder("Proof Sheet", "application/vnd.google-apps.spreadsheet"), {
          type: "text/csv",
          bytes: "Column,Value\nA,1\n",
        }),
        slides: await create(inFolder("Proof Slides", "application/vnd.google-apps.presentation")),
        pdf: await create(inFolder("proof.pdf"), { type: "application/pdf", bytes: pdf("Agora proof PDF") }),
        docx: await create(inFolder("proof.docx"), {
          type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          bytes: "Agora proof DOCX",
        }),
        pptx: await create(inFolder("proof.pptx"), {
          type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          bytes: "Agora proof PPTX",
        }),
        csv: await create(inFolder("proof.csv"), { type: "text/csv", bytes: "Column,Value\nB,2\n" }),
        md: await create(inFolder("proof.md"), { type: "text/markdown", bytes: "# Agora proof\n\nA Markdown file.\n" }),
        txt: await create(inFolder("proof.txt"), { type: "text/plain", bytes: "Agora proof text\n" }),
        nested: await create(
          { name: "nested.txt", parents: [subfolder] },
          { type: "text/plain", bytes: "Agora proof nested text\n" },
        ),
        png: await create(inFolder("proof.png"), { type: "image/png", bytes: PNG }),
      };
      const document = (id: string) => ({ nodeId: driveNodeId(id), outcome: "document" as const });
      return {
        rootFolderId: folder,
        editFileId: files.md,
        removeFileId: files.txt,
        expected: [
          { nodeId: driveNodeId(folder), outcome: "folder" },
          { nodeId: driveNodeId(subfolder), outcome: "folder" },
          ...[files.doc, files.sheet, files.slides, files.pdf, files.docx, files.pptx].map(document),
          ...[files.csv, files.md, files.txt, files.nested].map(document),
          { nodeId: driveNodeId(files.png), outcome: "unsupported_type" },
        ],
      };
    },
    async writeText(fileId, marker) {
      await call("PATCH", `/upload/drive/v3/files/${fileId}?uploadType=media`, {
        type: "text/markdown",
        bytes: marker,
      });
    },
    createDoc: (folderId, marker) =>
      create({ name: marker, mimeType: DOC, parents: [folderId] }, { type: "text/markdown", bytes: marker }),
    async trash(fileId) {
      await call("PATCH", `/drive/v3/files/${fileId}`, {
        type: "application/json",
        bytes: JSON.stringify({ trashed: true }),
      });
    },
    async remove(fileId) {
      await call("DELETE", `/drive/v3/files/${fileId}`);
    },
    async tearDown() {
      // What the folder holds goes with it, for good.
      if (runFolderId !== undefined) await call("DELETE", `/drive/v3/files/${runFolderId}`);
    },
  };
}
