import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect as connectHttp2 } from "node:http2";
import { get as getHttps } from "node:https";
import { connect } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { serveBuild } from "./measure-web-server.mjs";

/** A GET over the server's protocol: HTTP/2 over its own TLS, or HTTP/1.1. Answers the status, the body and how. */
async function get(server, path) {
  if (server.protocol === "http/1.1") {
    const response = await fetch(`${server.url}${path}`);
    const body = Buffer.from(await response.arrayBuffer());
    // fetch hands the body already decompressed, whatever its content-encoding said.
    const encoding = response.headers.get("content-encoding");
    return { status: response.status, encoding, body, alpn: "http/1.1", decoded: true };
  }
  // The certificate is the run's own, for 127.0.0.1: the test trusts it as the measuring browser does.
  const session = connectHttp2(server.url, { rejectUnauthorized: false });
  try {
    await new Promise((done, reject) => session.once("connect", done).once("error", reject));
    const request = session.request({ ":path": path });
    const headers = await new Promise((done, reject) => request.once("response", done).once("error", reject));
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    return {
      status: headers[":status"],
      encoding: headers["content-encoding"] ?? null,
      body: Buffer.concat(chunks),
      alpn: session.alpnProtocol,
      decoded: false,
    };
  } finally {
    session.close();
  }
}

const text = ({ encoding, body, decoded }) =>
  (encoding === "gzip" && !decoded ? gunzipSync(body) : body).toString("utf8");
const refused = (url) =>
  new Promise((done, reject) =>
    connect(Number(new URL(url).port), "127.0.0.1")
      .once("connect", reject)
      .once("error", done),
  );

// fails if: the server does not speak HTTP/2 over TLS by default (#686), nor HTTP/1.1 over it to a client of HTTP/1.1
// alone, nor HTTP/1.1 when asked, compression lies about
// its body, the SPA link fails or gets the sign-in page's document, or the sign-in or invite page does not (#679), an
// API request escapes, a key or certificate is written beside the build, or close leaves its port listening
test("the isolated server serves the built SPA over HTTP/2 or HTTP/1.1, with optional gzip, and releases its port", async (t) => {
  const directory = execFileSync("/usr/bin/mktemp", ["-d"], { encoding: "utf8" }).trim();
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, "assets"));
  writeFileSync(join(directory, "index.html"), "<h1>Production</h1>");
  writeFileSync(join(directory, "app.html"), "<h1>App</h1>");
  writeFileSync(join(directory, "assets/app.js"), 'console.log("production");');
  for (const protocol of [undefined, "http/1.1"]) {
    for (const compressed of [true, false]) {
      const server = await serveBuild(directory, compressed, protocol === undefined ? undefined : { protocol });
      try {
        assert.equal(server.protocol, protocol ?? "h2");
        assert.match(
          server.url,
          protocol === undefined ? /^https:\/\/127\.0\.0\.1:\d+$/ : /^http:\/\/127\.0\.0\.1:\d+$/,
        );
        const script = await get(server, "/assets/app.js");
        assert.equal(script.alpn, protocol ?? "h2");
        assert.equal(script.encoding, compressed ? "gzip" : null);
        assert.equal(text(script), 'console.log("production");');
        assert.equal(text(await get(server, "/rooms/room_test")), "<h1>App</h1>");
        for (const entry of ["/", "/sign-in", "/invite"]) {
          assert.equal(text(await get(server, entry)), "<h1>Production</h1>");
        }
        if (protocol === undefined) {
          // Playwright's request, which reads the scripts again for their gzip size, speaks HTTP/1.1 alone.
          const http1 = await new Promise((done, reject) =>
            getHttps(`${server.url}/assets/app.js`, { rejectUnauthorized: false }, (response) => {
              response.resume();
              done({ status: response.statusCode, alpn: response.socket.alpnProtocol });
            }).once("error", reject),
          );
          assert.deepEqual(http1, { status: 200, alpn: false });
        }
        assert.equal((await get(server, "/api/me")).status, 502);
        assert.equal((await get(server, "/assets/missing.js")).status, 404);
        assert.deepEqual(readdirSync(directory).sort(), ["app.html", "assets", "index.html"]);
      } finally {
        await server.close();
      }
      await refused(server.url);
    }
  }
});
