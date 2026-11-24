import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const envsh = new URL("../apps/web/attachment-image-origin.envsh", import.meta.url).pathname;

/** What the image's entrypoint does: source it, then the templates read what it exported. */
function run(origin) {
  return spawnSync("sh", ["-c", `. "$0" && printf '%s' "$ATTACHMENT_IMAGE_SRC"`, envsh], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...(origin === undefined ? {} : { ATTACHMENT_IMAGE_ORIGIN: origin }) },
  });
}

// fails if: without a storage origin the CSP changes at all
test("without an origin, img-src gains nothing", () => {
  for (const origin of [undefined, ""]) {
    const result = run(origin);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "");
  }
});

// fails if: one exact origin does not reach img-src
test("one origin goes to img-src", () => {
  for (const origin of [
    "https://storage.example.com",
    "https://bucket.storage.example.com:8443",
    "http://localhost:7070",
  ]) {
    const result = run(origin);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, ` ${origin}`);
  }
});

// fails if: a wildcard, a whole scheme, a path, a second source or another directive gets into the header
test("anything but one exact origin stops the web at startup", () => {
  for (const origin of [
    "*",
    "https://*.example.com",
    "https:",
    "https://",
    "https://storage.example.com/bucket",
    "https://storage.example.com https://other.example.com",
    "https://storage.example.com; script-src *",
    "https://storage.example.com\nX-Evil: 1",
    'https://storage.example.com"',
    "storage.example.com",
    "ftp://storage.example.com",
  ]) {
    const result = run(origin);
    assert.notEqual(result.status, 0, `took ${JSON.stringify(origin)}`);
    assert.match(result.stderr, /ATTACHMENT_IMAGE_ORIGIN/);
  }
});

// fails if: the origin reaches another directive, or the CSP without it is not the one the smoke test pins
test("only img-src reads the variable, and the template fills it", () => {
  const snippet = readFileSync(new URL("../apps/web/security-headers.conf", import.meta.url), "utf8");
  const csp = /Content-Security-Policy "([^"]*)"/.exec(snippet)?.[1] ?? "";
  assert.deepEqual(
    csp.split("; ").filter((directive) => directive.includes("$attachment_image_src")),
    ["img-src 'self' data: blob:$attachment_image_src"],
  );
  assert.equal(
    csp.replace("$attachment_image_src", "").replace("$call_media_connect_src", ""),
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
  );
  const template = readFileSync(new URL("../apps/web/nginx.conf.template", import.meta.url), "utf8");
  assert.match(template, /set \$attachment_image_src "\$\{ATTACHMENT_IMAGE_SRC\}";/);
  const dockerfile = readFileSync(new URL("../apps/web/Dockerfile", import.meta.url), "utf8");
  assert.match(dockerfile, /attachment-image-origin\.envsh \/docker-entrypoint\.d\//);
});
