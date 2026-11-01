import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createSecureServer } from "node:http2";
import { extname, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";

/**
 * #686: a certificate for 127.0.0.1 that lives one run, made by openssl into memory: the key is never written to disk,
 * and never to the build that the server serves.
 */
function localCertificate() {
  const pem = execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      "-",
      "-out",
      "-",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  const block = (label) => pem.match(new RegExp(`-----BEGIN ${label}-----[\\s\\S]+?-----END ${label}-----`))[0];
  return { key: block("PRIVATE KEY"), cert: block("CERTIFICATE") };
}

/**
 * The production build, as the staging serves it: HTTP/2 over TLS, as the Cloudflare speaks to the browser (#686), or
 * HTTP/1.1 without TLS (`protocol: "http/1.1"`), the method before #686, to compare the two on one commit.
 */
export async function serveBuild(directory, compressed, { protocol = "h2" } = {}) {
  const root = resolve(directory);
  const types = {
    ".js": "application/javascript",
    ".css": "text/css",
    ".html": "text/html",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
  };
  const cache = new Map();
  const handle = async (request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
      // The measurement server can never proxy to the real API, even if a fixture route is missing.
      if (path.startsWith("/api/")) {
        response.writeHead(502).end();
        return;
      }
      // #679: as nginx, the addresses of the pages with the entry's image (sign-in, invite) get index.html, which
      // preloads it, and every other app.html.
      const page = ["/", "/sign-in", "/invite"].includes(path) ? "index.html" : "app.html";
      const asset = path.startsWith("/assets/") || path.includes(".") ? path.slice(1) : page;
      const file = resolve(root, asset);
      if (!file.startsWith(root + sep)) {
        response.writeHead(403).end();
        return;
      }
      const type = types[extname(file)] ?? "application/octet-stream";
      const gzip = compressed && /javascript|css|html|svg/.test(type);
      if (!cache.has(file)) {
        const raw = await readFile(file);
        cache.set(file, gzip ? gzipSync(raw, { level: 6 }) : raw);
      }
      response.writeHead(200, {
        "content-type": type,
        "cache-control": "no-store",
        ...(gzip ? { "content-encoding": "gzip" } : {}),
      });
      response.end(cache.get(file));
    } catch {
      response.writeHead(404).end();
    }
  };
  // The browser negotiates HTTP/2, as with the Cloudflare; a client of HTTP/1.1 alone (Playwright's request, which
  // reads the scripts again for their gzip size) gets HTTP/1.1 over the same TLS, as the Cloudflare also gives it.
  const server =
    protocol === "h2" ? createSecureServer({ ...localCertificate(), allowHTTP1: true }, handle) : createServer(handle);
  // A secure HTTP/2 server has no closeAllConnections: its connections are kept to be closed with it.
  const sockets = new Set();
  server.on("secureConnection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  return {
    url: `${protocol === "h2" ? "https" : "http"}://127.0.0.1:${server.address().port}`,
    protocol,
    close: () =>
      new Promise((done, reject) => {
        if (protocol === "h2") for (const socket of sockets) socket.destroy();
        else server.closeAllConnections();
        server.close((error) => (error ? reject(error) : done()));
      }),
  };
}
