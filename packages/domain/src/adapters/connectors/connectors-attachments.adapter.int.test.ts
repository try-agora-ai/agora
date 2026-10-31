import { createServer } from "node:http";
import { ConnectorsContract } from "@agora/contracts";
import { afterEach, expect, it } from "vitest";
import { createConnectorsLibrarySources } from "./connectors-library-sources.ts";

// #709: the attachments of the Rooms' messages through the Connectors, faked at the network edge.

const TOKEN = "test-token-the-api-uses-on-connectors-00";
const WORKSPACE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const ROOM = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const FILE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const ANA = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3a1";
const OTHER = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2";

const stored = {
  file_id: `file_${FILE}`,
  name: "Plan.md",
  kind: "md",
  size_bytes: 6,
  uploaded_by: `user_${ANA}`,
  created_at: "2026-10-31T12:00:00.000Z",
};

type Received = { method: string; url: string; authorization: string | undefined; form: FormData | undefined };

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** Answers each `METHOD /path` with its status and body, and keeps what it received. */
async function fakeConnectors(routes: Record<string, { status: number; body: unknown }>) {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", async () => {
      const type = req.headers["content-type"];
      const form = type?.startsWith("multipart/form-data")
        ? await new Response(Buffer.concat(chunks), { headers: { "content-type": type } }).formData()
        : undefined;
      received.push({ method: req.method ?? "", url: req.url ?? "", authorization: req.headers.authorization, form });
      const route = routes[`${req.method} ${(req.url ?? "").split("?")[0]}`] ?? {
        status: 404,
        body: { code: "not_found" },
      };
      res.writeHead(route.status, { "content-type": "application/json" });
      res.end(JSON.stringify(route.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the fake Connectors are not listening");
  return { url: `http://127.0.0.1:${address.port}`, received };
}

// fails if: the file leaves without the token, without metadata the Connectors accept, or the answer keeps prefixes
it("sends the file with its Room and who sent it, and answers the attachment in the domain's ids", async () => {
  const connectors = await fakeConnectors({ "POST /v1/attachments": { status: 201, body: stored } });
  const attachments = createConnectorsLibrarySources({ url: `${connectors.url}/`, token: TOKEN });

  const kept = await attachments.storeAttachment({
    workspaceId: WORKSPACE,
    roomId: ROOM,
    name: "Plan.md",
    kind: "md",
    content: new Uint8Array(new TextEncoder().encode("# Plan")),
    uploadedBy: ANA,
  });

  expect(kept).toEqual({ id: FILE, name: "Plan.md", kind: "md", sizeBytes: 6, uploadedBy: ANA });
  const [request] = connectors.received;
  expect(request?.authorization).toBe(`Bearer ${TOKEN}`);
  expect(ConnectorsContract.AttachmentMetadata.parse(JSON.parse(String(request?.form?.get("metadata"))))).toEqual({
    workspace_id: `workspace_${WORKSPACE}`,
    room_id: `room_${ROOM}`,
    name: "Plan.md",
    kind: "md",
    uploaded_by: `user_${ANA}`,
  });
  const file = request?.form?.get("file");
  expect(file instanceof Blob ? await file.text() : undefined).toBe("# Plan");
});

// fails if: the ids asked are not sent in the Connectors' form, or none asked still calls them
it("finds attachments of the Room by the ids asked, and asks nothing for none", async () => {
  const connectors = await fakeConnectors({ "GET /v1/attachments": { status: 200, body: { attachments: [stored] } } });
  const attachments = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });

  expect(await attachments.findAttachments(WORKSPACE, ROOM, [])).toEqual([]);
  expect(connectors.received).toEqual([]);
  const found = await attachments.findAttachments(WORKSPACE, ROOM, [FILE, OTHER]);

  expect(found.map((one) => one.id)).toEqual([FILE]);
  const query = new URL(connectors.received[0]?.url ?? "", "http://x").searchParams;
  expect(Object.fromEntries(query)).toEqual({
    workspace_id: `workspace_${WORKSPACE}`,
    room_id: `room_${ROOM}`,
    file_ids: `file_${FILE},file_${OTHER}`,
  });
});

// fails if: an attachment the Room does not have reads as an address, or an error of the Connectors as none
it("answers the attachment's address, none for one the Room does not have, and fails on an error", async () => {
  const path = `/v1/attachments/file_${FILE}/url`;
  const found = await fakeConnectors({
    [`GET ${path}`]: { status: 200, body: { url: "http://blobs.test/a", expires_at: "2026-10-31T12:05:00.000Z" } },
  });
  const missing = await fakeConnectors({});
  const broken = await fakeConnectors({ [`GET ${path}`]: { status: 400, body: { code: "invalid_request" } } });

  expect(
    await createConnectorsLibrarySources({ url: found.url, token: TOKEN }).attachmentUrl(WORKSPACE, ROOM, FILE),
  ).toBe("http://blobs.test/a");
  expect(
    await createConnectorsLibrarySources({ url: missing.url, token: TOKEN }).attachmentUrl(WORKSPACE, ROOM, FILE),
  ).toBeUndefined();
  await expect(
    createConnectorsLibrarySources({ url: broken.url, token: TOKEN }).attachmentUrl(WORKSPACE, ROOM, FILE),
  ).rejects.toThrow("The Connectors answered 400 invalid_request");
  expect(Object.fromEntries(new URL(found.received[0]?.url ?? "", "http://x").searchParams)).toEqual({
    workspace_id: `workspace_${WORKSPACE}`,
    room_id: `room_${ROOM}`,
  });
});
