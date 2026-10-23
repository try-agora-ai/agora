import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
// The Connectors' own fakes of Notion's and Drive's APIs (#251, #253), the same recorded workspaces their tests read.
import { FakeDrive } from "../../apps/connectors/src/testing/fake-drive.ts";
import { FakeNotion } from "../../apps/connectors/src/testing/fake-notion.ts";
import { FakeOAuth, SOURCE_TOKENS } from "./fake-oauth.ts";

// #261: the third parties of the Library, faked at the network edge for the end-to-end run, in the process of the
// global setup: Notion's and Google's OAuth, Notion's API and Drive's API. The spec changes Notion in its own process,
// so the fakes take its changes over a small HTTP control of their own (`changeSources`).

/** What the spec changes at a source while the Connectors keep it in sync. */
export type SourceChange =
  /** A page with one paragraph per text, created now under the page `parentId`. */
  | { kind: "notion_page_added"; id: string; title: string; paragraphs: string[]; parentId: string }
  /** The page is deleted for good, out of the trash: Notion no longer knows it. */
  | { kind: "notion_page_deleted"; id: string };

export type FakeSources = {
  oauth: FakeOAuth;
  notion: FakeNotion;
  drive: FakeDrive;
  /** Where the spec posts a `SourceChange`. */
  controlUrl: string;
  close: () => Promise<void>;
};

export async function startFakeSources(): Promise<FakeSources> {
  const oauth = await new FakeOAuth().start();
  const notion = await new FakeNotion({ token: SOURCE_TOKENS.notion }).start();
  const drive = await new FakeDrive({ token: SOURCE_TOKENS.google }).start();
  const apply = (change: SourceChange) => {
    if (change.kind === "notion_page_added") notion.addPage(change);
    else notion.deletePage(change.id);
  };
  const control = createServer((request, response) => {
    handleControl(request, response, apply).catch((error: unknown) => {
      response.writeHead(500, { "content-type": "text/plain" }).end(String(error));
    });
  });
  control.listen(0, "127.0.0.1");
  await once(control, "listening");
  const address = control.address();
  if (address === null || typeof address === "string") throw new Error("the sources' control is not on a TCP port");
  return {
    oauth,
    notion,
    drive,
    controlUrl: `http://127.0.0.1:${address.port}/changes`,
    close: async () => {
      control.closeAllConnections();
      control.close();
      await Promise.all([once(control, "close"), oauth.close(), notion.close(), drive.close()]);
    },
  };
}

async function handleControl(
  request: IncomingMessage,
  response: ServerResponse,
  apply: (change: SourceChange) => void,
) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  if (request.method !== "POST" || request.url !== "/changes") {
    response.writeHead(404, { "content-type": "text/plain" }).end(`unknown control ${request.method} ${request.url}`);
    return;
  }
  // The spec is the only caller, and it sends a `SourceChange`; a wrong one fails in the fake, loudly.
  apply(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  response.writeHead(204).end();
}

/** Called by the spec: applies `change` at the fake source, through its control. */
export async function changeSource(controlUrl: string, change: SourceChange): Promise<void> {
  const response = await fetch(controlUrl, { method: "POST", body: JSON.stringify(change) });
  if (response.status !== 204) throw new Error(`the fake sources refused ${change.kind}: ${await response.text()}`);
}
