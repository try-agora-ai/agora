import { randomUUID } from "node:crypto";
import { driveNodeId } from "../drive/read.ts";
import { databaseNodeId, pageNodeId } from "../notion/parents.ts";
import { ACME_DRIVE, FakeDrive } from "../testing/fake-drive.ts";
import { FakeGoogleOAuth } from "../testing/fake-google-oauth.ts";
import { ACME, FakeNotion } from "../testing/fake-notion.ts";
import type { ProofSide } from "./run.ts";
import { Secrets } from "./secrets.ts";
import type { DriveWriter, NotionWriter } from "./writers.ts";

// #260: the recorded side of the proof: the fakes the Connectors' tests run against, in this process, with writers that
// change them in memory. The proof runs the same steps on them as on the real services, and compares the answers. The
// command's own tests run it on both sides.

// The table of the Tasks database in `acme-workspace.json`.
const TASKS_TABLE = "1a2b3c4d-0d51-4000-8000-000000000d51";

export type FakeSide = {
  side: ProofSide;
  notion: FakeNotion;
  drive: FakeDrive;
  close(): Promise<void>;
};

/** Notion's minute, as its times are. */
const minute = () => {
  const now = new Date();
  now.setUTCSeconds(0, 0);
  return now.toISOString();
};

function notionWriter(notion: FakeNotion): NotionWriter {
  return {
    setUp: () =>
      Promise.resolve({
        rootPageId: ACME.handbook,
        parentPageId: ACME.handbook,
        editPageId: ACME.holidays,
        databaseId: ACME.tasks,
        dataSourceId: TASKS_TABLE,
        rowId: ACME.beta,
        expected: [
          pageNodeId(ACME.handbook),
          pageNodeId(ACME.holidays),
          pageNodeId(ACME.regional),
          databaseNodeId(ACME.tasks),
          pageNodeId(ACME.beta),
          pageNodeId(ACME.designer),
        ],
      }),
    writeText: (pageId, marker) => {
      notion.editPage(pageId, [marker]);
      return Promise.resolve();
    },
    createPage: (parentPageId, marker) => {
      const id = randomUUID();
      notion.addPage({ id, title: marker, paragraphs: [marker], parentId: parentPageId });
      return Promise.resolve(id);
    },
    createRow: (dataSourceId, marker) => {
      const id = randomUUID();
      notion.addRow({ id, dataSourceId, title: marker, createdTime: minute() });
      return Promise.resolve(id);
    },
    trash: (pageId) => {
      notion.trashPage(pageId);
      return Promise.resolve();
    },
    tearDown: () => Promise.resolve(),
  };
}

function driveWriter(drive: FakeDrive): DriveWriter {
  const document = (id: string) => ({ nodeId: driveNodeId(id), outcome: "document" as const });
  return {
    setUp: () =>
      Promise.resolve({
        rootFolderId: ACME_DRIVE.handbook,
        editFileId: ACME_DRIVE.vacation,
        removeFileId: ACME_DRIVE.parking,
        expected: [
          { nodeId: driveNodeId(ACME_DRIVE.handbook), outcome: "folder" },
          { nodeId: driveNodeId(ACME_DRIVE.holidays), outcome: "folder" },
          document(ACME_DRIVE.vacation),
          document(ACME_DRIVE.calendar),
          document(ACME_DRIVE.offices),
          document(ACME_DRIVE.benefits),
          document(ACME_DRIVE.contract),
          document(ACME_DRIVE.onboarding),
          document(ACME_DRIVE.desks),
          document(ACME_DRIVE.offsite),
          document(ACME_DRIVE.parking),
          { nodeId: driveNodeId(ACME_DRIVE.photo), outcome: "unsupported_type" },
        ],
      }),
    writeText: (fileId, marker) => {
      drive.editDoc(fileId, marker);
      return Promise.resolve();
    },
    createDoc: (folderId, marker) => {
      const id = `1Proof${randomUUID().replaceAll("-", "")}`;
      drive.addDoc({ id, name: marker, parentId: folderId, markdown: marker });
      return Promise.resolve(id);
    },
    trash: (fileId) => {
      drive.trash(fileId);
      return Promise.resolve();
    },
    remove: (fileId) => {
      drive.delete(fileId);
      return Promise.resolve();
    },
    tearDown: () => Promise.resolve(),
  };
}

/** The fakes, started, as a side of the proof; `close` stops them. Each side has its own tokens. */
export async function startFakeSide(): Promise<FakeSide> {
  const notionToken = `secret_fake-${randomUUID()}`;
  const driveToken = `ya29.fake-${randomUUID()}`;
  const client = { id: "fake-client.apps.googleusercontent.com", secret: `fake-secret-${randomUUID()}` };
  const refreshToken = `1//fake-${randomUUID()}`;
  const notion = await new FakeNotion({ token: notionToken }).start();
  const drive = await new FakeDrive({ token: driveToken }).start();
  const oauth = await new FakeGoogleOAuth({ client, refreshToken, accessToken: driveToken }).start();
  return {
    notion,
    drive,
    side: {
      notion: { url: notion.url, token: notionToken, minIntervalMs: 0, writer: notionWriter(notion) },
      google: {
        tokenUrl: oauth.url,
        client,
        refreshToken,
        driveUrl: drive.url,
        sheetsUrl: drive.url,
        minIntervalMs: { drive: 0, sheets: 0 },
        writer: driveWriter(drive),
      },
      secrets: new Secrets([notionToken, driveToken, client.secret, refreshToken]),
    },
    async close() {
      await Promise.all([notion.close(), drive.close(), oauth.close()]);
    },
  };
}
