import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const envsh = new URL("../apps/web/call-media-origin.envsh", import.meta.url).pathname;

/** What the image's entrypoint does: source it, then the templates read what it exported. */
function run(url) {
  return spawnSync("sh", ["-c", `. "$0" && printf '%s' "$CALL_MEDIA_CONNECT_SRC"`, envsh], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...(url === undefined ? {} : { CALL_MEDIA_URL: url }) },
  });
}

// fails if: without the call media the CSP changes at all
test("without the call media, connect-src gains nothing", () => {
  for (const url of [undefined, ""]) {
    const result = run(url);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "");
  }
});

// fails if: the browser cannot open the media server's socket, or its HTTPS check of the connection, at that one host
test("the media server's host goes to connect-src, as a socket and as HTTPS", () => {
  for (const [url, sources] of [
    [
      "wss://agora-staging-abc123.livekit.cloud",
      " wss://agora-staging-abc123.livekit.cloud https://agora-staging-abc123.livekit.cloud",
    ],
    ["wss://media.example.com:7880", " wss://media.example.com:7880 https://media.example.com:7880"],
    ["ws://localhost:7880", " ws://localhost:7880 http://localhost:7880"],
  ]) {
    const result = run(url);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, sources);
  }
});

// fails if: a wildcard, a path, a second source or another directive gets into the header
test("anything but one exact address of the media server stops the web at startup", () => {
  for (const url of [
    "*",
    "wss://*.livekit.cloud",
    "wss:",
    "wss://",
    "https://media.example.com",
    "wss://media.example.com/rtc",
    "wss://media.example.com wss://other.example.com",
    "wss://media.example.com; script-src *",
    "wss://media.example.com\nX-Evil: 1",
    'wss://media.example.com"',
    "media.example.com",
  ]) {
    const result = run(url);
    assert.notEqual(result.status, 0, `took ${JSON.stringify(url)}`);
    assert.match(result.stderr, /CALL_MEDIA_URL/);
  }
});

// fails if: the address reaches another directive, or the image does not run the check before filling the template
test("only connect-src reads the variable, and the template fills it", () => {
  const snippet = readFileSync(new URL("../apps/web/security-headers.conf", import.meta.url), "utf8");
  const csp = /Content-Security-Policy "([^"]*)"/.exec(snippet)?.[1] ?? "";
  assert.deepEqual(
    csp.split("; ").filter((directive) => directive.includes("$call_media_connect_src")),
    ["connect-src 'self'$call_media_connect_src"],
  );
  const template = readFileSync(new URL("../apps/web/nginx.conf.template", import.meta.url), "utf8");
  assert.match(template, /set \$call_media_connect_src "\$\{CALL_MEDIA_CONNECT_SRC\}";/);
  const dockerfile = readFileSync(new URL("../apps/web/Dockerfile", import.meta.url), "utf8");
  assert.match(dockerfile, /call-media-origin\.envsh \/docker-entrypoint\.d\//);
});
