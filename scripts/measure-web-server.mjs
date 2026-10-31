import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";

export async function serveBuild(directory, compressed) {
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
  const server = createServer(async (request, response) => {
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
  });
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((done, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : done()));
      }),
  };
}
