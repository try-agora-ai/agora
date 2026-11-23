import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const smoke = readFileSync(new URL("./smoke-images.sh", import.meta.url), "utf8");

/** Each `docker rm` command of the script, with its continuation lines joined. */
const removals = smoke
  .replace(/\\\n\s*/g, " ")
  .split("\n")
  .flatMap((line) => line.match(/docker rm\b[^;|&]*/g) ?? []);

const removesVolumes = (command) => /\s(-[a-z]*v[a-z]*|--volumes)(\s|$)/.test(command);

// fails if: a container is removed without its anonymous volumes, and every run leaves the Postgres data volume behind
test("the image smoke removes its containers together with their anonymous volumes", () => {
  assert.ok(removals.length > 0, "the smoke removes no container");
  assert.deepEqual(
    removals.filter((command) => !removesVolumes(command)),
    [],
  );
});

/** The line that names every container, network and image tag of one run. */
const idLine = smoke.split("\n").find((line) => /^id=/.test(line));

// fails if: the run is named after its PID, which is the same in every sandbox (3), so two smokes at once use the
// same containers and one's cleanup removes the other's (#335)
test("the image smoke names its run by a random id, not by its PID", () => {
  assert.ok(idLine, "the smoke has no id line");
  assert.doesNotMatch(idLine, /\$\$|BASHPID/);
  assert.match(idLine, /\/dev\/urandom/);
});

function checkSseDump(dump, diagnostic = "") {
  // Execute the smoke's actual assertion, replacing only Docker's nginx dump with a fixture.
  const assertion = smoke.slice(
    smoke.indexOf('docker exec "$id-web-ok" nginx -T'),
    smoke.indexOf("# The stream never ends:"),
  );
  assert.ok(assertion.includes("nginx -T"), "The smoke must check the effective nginx configuration");
  return spawnSync(
    "bash",
    [
      "-c",
      `set -euo pipefail\nid=fixture\ndocker() { printf '%s' "$NGINX_DUMP"; printf '%s' "$NGINX_DIAGNOSTIC" >&2; }\n${assertion}`,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        NGINX_DUMP: dump,
        NGINX_DIAGNOSTIC: diagnostic,
      },
    },
  );
}

function checkSse(api, library = "", extra = "", snippet = "proxy_buffering off;") {
  return checkSseDump(`# configuration file /etc/nginx/nginx.conf:
http { include /etc/nginx/conf.d/*.conf; }
# configuration file /etc/nginx/conf.d/default.conf:
server {
  listen 8080;
  location /api/ { ${api} }
  location = /api/library/files { ${library} }
  ${extra}
}
# configuration file /etc/nginx/snippets/api-proxy.conf:
${snippet}
`);
}

// fails if: nginx's stderr diagnostic is parsed as a directive after the real web configuration (#567, review 2)
test("the SSE smoke accepts the real web configuration with nginx diagnostics on stderr", () => {
  const variables = {
    PORT: "8080",
    API_ORIGIN: "http://fake-api:3000",
    NGINX_RESOLVER: "127.0.0.11",
    LIBRARY_UPLOAD_BODY_MAX_BYTES: "52494336",
    ATTACHMENT_IMAGE_SRC: "",
    CALL_MEDIA_CONNECT_SRC: "",
  };
  const config = readFileSync(new URL("../apps/web/nginx.conf.template", import.meta.url), "utf8").replace(
    /\$\{([A-Z_]+)\}/g,
    (_, name) => variables[name],
  );
  const dump = `# configuration file /etc/nginx/nginx.conf:
events { worker_connections 1024; }
http { include /etc/nginx/conf.d/*.conf; }
# configuration file /etc/nginx/conf.d/default.conf:
${config}
# configuration file /etc/nginx/snippets/api-proxy.conf:
${readFileSync(new URL("../apps/web/api-proxy.conf", import.meta.url), "utf8")}
# configuration file /etc/nginx/snippets/security-headers.conf:
${readFileSync(new URL("../apps/web/security-headers.conf", import.meta.url), "utf8")}
`;
  const run = checkSseDump(dump, "nginx: configuration file /etc/nginx/nginx.conf test is successful\n");
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /SSE \/api\/realtime: location \/api\/ sets proxy_buffering off/);
});

// fails if: buffering off in the Library satisfies the smoke while the SSE location buffers (#567, review 1)
test("the SSE smoke rejects buffering on in API even with buffering off in Library", () => {
  const run = checkSse("proxy_buffering on;", "proxy_buffering off;");
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /SSE.*proxy_buffering off/);
});

// fails if: includes are not expanded, or an unrelated location's buffering setting rejects a valid SSE route
test("the SSE smoke resolves the proxy snippet in the API location", () => {
  const run = checkSse("# SSE proxy\ninclude /etc/nginx/snippets/api-proxy.conf;", "proxy_buffering on;");
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /SSE \/api\/realtime: location \/api\/ sets proxy_buffering off/);
});

// fails if: the server selected by the client becomes ambiguous but the analyzer accepts its first candidate
test("the SSE smoke refuses multiple HTTP servers", () => {
  const run = checkSse("proxy_buffering off;", "", "} server { listen 8081; location / { proxy_buffering off; }");
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /single HTTP server/);
});

// fails if: an off directive in a comment or a quoted response body is treated as effective configuration
test("the SSE smoke ignores directives inside comments and quoted strings", () => {
  const run = checkSse('return 200 "{ proxy_buffering off; }"; # proxy_buffering off;\n', "proxy_buffering off;");
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /SSE.*proxy_buffering off/);
});

// fails if: exact or longer prefix SSE locations override /api/ but the smoke still accepts the parent
for (const location of ["= /api/realtime", "/api/realtime", "^~ /api/realtime"]) {
  test(`the SSE smoke checks the selected ${location} location`, () => {
    const run = checkSse("proxy_buffering off;", "", `location ${location} { proxy_buffering on; }`);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /SSE.*proxy_buffering off/);
  });
}

// fails if: the longest prefix takes precedence over an exact SSE location
test("the SSE smoke prefers the exact SSE location to a buffered prefix", () => {
  const run = checkSse("proxy_buffering on;", "", "location = /api/realtime { proxy_buffering off; }");
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

// fails if: removing buffering off from the common snippet goes unnoticed
test("the SSE smoke rejects a proxy snippet without buffering off", () => {
  const run = checkSse(
    "include /etc/nginx/snippets/api-proxy.conf;",
    "proxy_buffering off;",
    "",
    "proxy_read_timeout 1h;",
  );
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /SSE.*proxy_buffering off/);
});

// fails if: routing the analyzer cannot resolve is silently accepted
for (const extra of [
  "location ~ /api/realtime { proxy_buffering on; }",
  "location /other { location /other/nested { proxy_buffering off; } }",
]) {
  test(`the SSE smoke fails closed for unsupported routing: ${extra}`, () => {
    const run = checkSse("proxy_buffering off;", "", extra);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /SSE routing analysis/);
  });
}
