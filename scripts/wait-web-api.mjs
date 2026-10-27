// The image smoke must call this only after the replacement API is healthy and old requests have completed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

function request(origin, path, agent) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${origin}${path}`, { agent }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode, date: Date.parse(res.headers.date) }));
    });
    req.setTimeout(2000, () => req.destroy(new Error("The web readiness request timed out")));
    req.on("error", reject);
  });
}

export async function waitWebApi(origin, agent, container) {
  const config = execFileSync("docker", ["exec", container, "nginx", "-T"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const validity = [...config.matchAll(/^\s*resolver\s+[^;]*\bvalid=(\d+)s\b[^;]*;/gm)];
  assert.equal(validity.length, 1, "The smoke requires one explicit resolver validity in seconds");
  const seconds = Number(validity[0][1]);
  assert.ok(seconds > 0 && seconds < 60, "The resolver validity must fit the existing 60-second readiness budget");
  const first = await request(origin, "/", agent);
  assert.equal(first.status, 200);
  assert.ok(Number.isFinite(first.date), "nginx must expose its clock in the Date header");
  const expires = first.date + seconds * 1000;
  const deadline = Date.now() + 60_000;
  let observed = first.date;
  // #552: resolver caches belong to workers. A cold worker's 200 says nothing about another worker's cache.
  // nginx considers a cache valid through its expiry second (rn->valid >= ngx_time()). Observe its own Date
  // strictly beyond that boundary, without querying /api (which could conceal a 502 behind a successful retry).
  while (observed <= expires) {
    assert.ok(Date.now() < deadline, "nginx's clock did not cross the DNS expiry within 60 seconds");
    await setTimeout(100);
    const response = await request(origin, "/", agent);
    assert.equal(response.status, 200);
    assert.ok(Number.isFinite(response.date), "nginx lost its Date header");
    observed = response.date;
  }
  console.log(
    `DNS caches expired: nginx Date ${new Date(observed).toISOString()} > ${new Date(expires).toISOString()} (valid=${seconds}s)`,
  );
  const health = await request(origin, "/api/health", agent);
  assert.equal(health.status, 200, "The proxy must reach the replacement API after DNS expiry; no retries");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await waitWebApi(process.argv[2], undefined, process.argv[3]);
