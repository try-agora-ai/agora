import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { run } from "./figma-comments.mjs";

async function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "agora-figma-comments-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const tokenFile = join(directory, "token");
  const sectionFile = join(directory, "section.json");
  writeFileSync(tokenFile, "test-figma-secret\n");
  writeFileSync(
    sectionFile,
    JSON.stringify({
      fileKey: "design123",
      sectionId: "10:1",
      nodeIds: ["10:1", "10:2"],
      bounds: { x: 100, y: 200, width: 400, height: 300 },
    }),
  );
  const output = [];
  const requests = [];
  const comments = [
    { id: "other", parent_id: "", resolved_at: null, client_meta: { node_id: "20:1" }, message: "Other section" },
    { id: "closed", parent_id: "", resolved_at: "2026-10-15", client_meta: { node_id: "10:2" }, message: "Done" },
    { id: "reply", parent_id: "root", message: "Earlier reply" },
    { id: "root", parent_id: "", resolved_at: null, client_meta: { node_id: "10:2" }, message: "Fix spacing" },
    { id: "absolute", parent_id: "", resolved_at: null, client_meta: { x: 150, y: 250 }, message: "Fix label" },
  ];
  const options = {
    env: { FIGMA_TOKEN_FILE: tokenFile },
    output: (value) => output.push(value),
    fetch: async (url, init) => {
      requests.push({
        url: String(url),
        method: init.method,
        headers: init.headers,
        body: init.body,
        redirect: init.redirect,
      });
      return Response.json({ comments });
    },
  };
  return { run, options, sectionFile, directory, output, requests, comments };
}

// fails if: listing includes resolved threads or another section, or drops replies and absolute pins
test("lists open threads in the section with their replies and absolute pins", async (t) => {
  const f = await fixture(t);
  assert.equal(await f.run(["list", "design123", f.sectionFile], f.options), 0);
  assert.deepEqual(
    JSON.parse(f.output[0]).map((thread) => [thread.id, thread.replies.map((reply) => reply.id)]),
    [
      ["root", ["reply"]],
      ["absolute", []],
    ],
  );
  assert.equal(f.requests[0].url, "https://api.figma.com/v1/files/design123/comments");
  assert.equal(f.requests[0].headers["X-Figma-Token"], "test-figma-secret");
});

// fails if: a token that Figma reflects in a listed comment reaches the output
test("redacts a credential reflected in a listed comment", async (t) => {
  const f = await fixture(t);
  f.comments.find((comment) => comment.id === "reply").message = "Echo test-figma-secret";
  assert.equal(await f.run(["list", "design123", f.sectionFile], f.options), 0);
  assert.equal(f.output.join("").includes("test-figma-secret"), false);
  assert.equal(JSON.parse(f.output[0])[0].replies[0].message, "Echo [REDACTED]");
});

// fails if: the authenticated GET follows a redirect, which would forward the token to another host
test("refuses redirects on the authenticated listing request", async (t) => {
  const f = await fixture(t);
  assert.equal(await f.run(["list", "design123", f.sectionFile], f.options), 0);
  assert.deepEqual(
    f.requests.map((request) => [request.method, request.redirect]),
    [["GET", "error"]],
  );
});

// fails if: replying posts a new thread, sends the wrong text, or leaks a token reflected by Figma
test("replies to an open root in the section using text from a file and redacts reflected credentials", async (t) => {
  const f = await fixture(t);
  const messageFile = join(f.directory, "reply.txt");
  writeFileSync(messageFile, "Spacing now uses the approved token.\n");
  const get = f.options.fetch;
  f.options.fetch = async (url, init) => {
    if (init.method === "GET") return get(url, init);
    f.requests.push({ url: String(url), method: init.method, body: init.body, redirect: init.redirect });
    return Response.json({ id: "new-reply", parent_id: "root", message: "test-figma-secret" });
  };
  assert.equal(await f.run(["reply", "design123", f.sectionFile, "root", messageFile], f.options), 0);
  assert.equal(f.requests[1].method, "POST");
  assert.equal(f.requests[1].url, "https://api.figma.com/v1/files/design123/comments");
  assert.deepEqual(JSON.parse(f.requests[1].body), {
    comment_id: "root",
    message: "Spacing now uses the approved token.",
  });
  assert.equal(f.requests[1].redirect, "error");
  assert.equal(f.output.join("").includes("test-figma-secret"), false);
  assert.equal(JSON.parse(f.output[0]).parent_id, "root");
});

// fails if: malformed manifests silently target the whole file or a different file
test("rejects a section manifest without the section itself in its node list before making a request", async (t) => {
  const f = await fixture(t);
  writeFileSync(f.sectionFile, JSON.stringify({ fileKey: "design123", sectionId: "10:1", nodeIds: ["10:2"] }));
  assert.equal(await f.run(["list", "design123", f.sectionFile], f.options), 1);
  assert.equal(f.requests.length, 0);
});

// fails if: a reply can cross the section boundary, target a reply, or reopen a resolved thread
test("refuses to reply to a different section, a child comment or a resolved root", async (t) => {
  const f = await fixture(t);
  const messageFile = join(f.directory, "reply.txt");
  writeFileSync(messageFile, "Changed.");
  for (const id of ["other", "reply", "closed", "missing"]) {
    assert.equal(await f.run(["reply", "design123", f.sectionFile, id, messageFile], f.options), 1);
  }
  assert.deepEqual(
    f.requests.map((request) => request.method),
    ["GET", "GET", "GET", "GET"],
  );
});

// fails if: HTTP errors or transport errors reflect secrets, or POST is automatically retried
test("reports errors without response bodies or credentials and never retries a failed POST", async (t) => {
  const f = await fixture(t);
  f.options.fetch = async () => new Response("test-figma-secret", { status: 403 });
  assert.equal(await f.run(["list", "design123", f.sectionFile], f.options), 1);
  assert.equal(f.output[0], "Figma request failed (HTTP 403).");
  f.options.fetch = async () => {
    throw new Error("test-figma-secret");
  };
  assert.equal(await f.run(["list", "design123", f.sectionFile], f.options), 1);
  const messageFile = join(f.directory, "reply.txt");
  writeFileSync(messageFile, "Changed.");
  let posts = 0;
  f.options.fetch = async (_url, init) => {
    if (init.method === "GET") return Response.json({ comments: f.comments });
    posts += 1;
    return new Response("test-figma-secret", { status: 429 });
  };
  assert.equal(await f.run(["reply", "design123", f.sectionFile, "root", messageFile], f.options), 1);
  assert.equal(posts, 1);
  assert.equal(f.output.join("").includes("test-figma-secret"), false);
});

// fails if: the command reads a missing/empty credential or posts empty text or the credential as text
test("rejects missing or empty tokens and empty or credential-bearing replies", async (t) => {
  const f = await fixture(t);
  const messageFile = join(f.directory, "reply.txt");
  for (const text of [" ", "test-figma-secret"]) {
    writeFileSync(messageFile, text);
    assert.equal(await f.run(["reply", "design123", f.sectionFile, "root", messageFile], f.options), 1);
  }
  assert.equal(
    f.requests.every((request) => request.method === "GET"),
    true,
  );
  writeFileSync(f.options.env.FIGMA_TOKEN_FILE, "\n");
  assert.equal(await f.run(["list", "design123", f.sectionFile], f.options), 1);
  f.options.env.FIGMA_TOKEN_FILE = join(f.directory, "absent");
  assert.equal(await f.run(["list", "design123", f.sectionFile], f.options), 1);
});

// fails if: a copied manifest from another file or malformed CLI arguments can make any request
test("rejects another file's manifest and unsupported commands before contacting Figma", async (t) => {
  const f = await fixture(t);
  assert.equal(await f.run(["list", "another123", f.sectionFile], f.options), 1);
  assert.equal(await f.run(["resolve", "design123", f.sectionFile], f.options), 1);
  assert.equal(await f.run(["list", "../design123", f.sectionFile], f.options), 1);
  assert.equal(await f.run([], f.options), 1);
  assert.equal(f.requests.length, 0);
});
