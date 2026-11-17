// Run by smoke-images.sh with the built web and API images; no extra image or dependency is required.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { setTimeout } from "node:timers/promises";
import { waitWebApi } from "./wait-web-api.mjs";

const [webImage, apiImage] = process.argv.slice(2);
assert.ok(webImage && apiImage, "Usage: node scripts/smoke-web-dns.mjs <web-image> <api-image>");
const id = `agora-dns-${randomUUID()}`;
const directory = execFileSync("/usr/bin/mktemp", ["-d"], { encoding: "utf8" }).trim();
chmodSync(directory, 0o755);
const agents = [];
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const imageFile = (path) => docker("run", "--rm", "--entrypoint", "cat", webImage, path);
const copyConfig = (name, content, target) => {
  const path = execFileSync("/usr/bin/mktemp", [`${directory}/${name}.XXXXXX`], { encoding: "utf8" }).trim();
  writeFileSync(path, content);
  chmodSync(path, 0o644);
  docker("cp", path, `${id}-web:${target}`);
};
let origin;
function request(agent, path = "/") {
  return new Promise((resolve, reject) => {
    const req = http.get(`${origin}${path}`, { agent }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.setTimeout(3000, () => req.destroy(new Error("The proxy request timed out")));
    req.on("error", reject);
  });
}
async function ready(name) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (docker("logs", name).includes("fixture ready")) return;
    await setTimeout(50);
  }
  assert.fail(`${name} did not start`);
}
const startApi = () =>
  docker(
    "run",
    "-d",
    "--name",
    `${id}-api`,
    "--network",
    id,
    "--network-alias",
    "api",
    "--entrypoint",
    "node",
    apiImage,
    "-e",
    `
    require("node:http").createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", path: req.url }));
    }).listen(3000, () => console.log("fixture ready"));`,
  );
const apiIp = () => docker("inspect", "-f", `{{(index .NetworkSettings.Networks "${id}").IPAddress}}`, `${id}-api`);

try {
  // Newer Docker engines (Blacksmith's runners) accept `--ip` only on a network with a configured subnet: keep the one
  // the daemon picked, and create the network again with it.
  docker("network", "create", id);
  const subnet = docker("network", "inspect", "-f", "{{(index .IPAM.Config 0).Subnet}}", id);
  docker("network", "rm", id);
  docker("network", "create", "--subnet", subnet, id);
  startApi();
  await ready(`${id}-api`);
  const diagnostic = "\nadd_header X-Smoke-Worker $pid always;\nadd_header X-Smoke-Upstream $upstream_addr always;\n";
  const config = imageFile("/etc/nginx/nginx.conf").replace(/worker_processes\s+\w+;/, "worker_processes 4;");
  docker(
    "create",
    "--name",
    `${id}-web`,
    "--network",
    id,
    "-p",
    "127.0.0.1::8080",
    "-e",
    "API_ORIGIN=http://api:3000",
    "-e",
    "NGINX_RESOLVER=127.0.0.11",
    webImage,
  );
  copyConfig("nginx.conf", config, "/etc/nginx/nginx.conf");
  copyConfig(
    "proxy.conf",
    imageFile("/etc/nginx/snippets/api-proxy.conf") + diagnostic,
    "/etc/nginx/snippets/api-proxy.conf",
  );
  copyConfig(
    "security.conf",
    imageFile("/etc/nginx/snippets/security-headers.conf") + diagnostic,
    "/etc/nginx/snippets/security-headers.conf",
  );
  docker("start", `${id}-web`);
  origin = `http://${docker("port", `${id}-web`, "8080/tcp").split("\n")[0]}`;
  const deadline = Date.now() + 10_000;
  while (
    !(() => {
      const logs = spawnSync("docker", ["logs", `${id}-web`], { encoding: "utf8" });
      return `${logs.stdout}${logs.stderr}`.includes("start worker processes");
    })()
  ) {
    assert.ok(Date.now() < deadline, "nginx did not start its workers");
    await setTimeout(50);
  }
  // Keep one TCP connection per worker: each subsequent request reaches that same worker's resolver cache.
  const workers = new Map();
  for (let attempt = 0; workers.size < 4 && attempt < 200; attempt++) {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    agents.push(agent);
    const response = await request(agent);
    const pid = response.headers["x-smoke-worker"];
    assert.ok(pid, "The diagnostic worker header is missing");
    if (workers.has(pid)) agent.destroy();
    else workers.set(pid, agent);
  }
  assert.equal(workers.size, 4, "The scenario must reach all four workers");
  const [warm, cold] = workers.values();
  const resolver = imageFile("/etc/nginx/templates/default.conf.template").match(/resolver[^;]+valid=(\d+)s/);
  assert.ok(resolver, "The image must configure an explicit DNS cache validity");
  const oldIp = apiIp();
  const warmed = await request(warm, "/api/health");
  assert.equal(warmed.status, 200);
  assert.equal(warmed.headers["x-smoke-upstream"], `${oldIp}:3000`);
  docker("rm", "-f", "-v", `${id}-api`);
  // Occupy the exact old address, so the replacement cannot reuse it.
  docker(
    "run",
    "-d",
    "--name",
    `${id}-holder`,
    "--network",
    id,
    "--ip",
    oldIp,
    "--entrypoint",
    "node",
    apiImage,
    "-e",
    "setInterval(() => {}, 1000)",
  );
  startApi();
  await ready(`${id}-api`);
  const newIp = apiIp();
  assert.notEqual(newIp, oldIp, "The API must actually change address");
  const discovered = await request(cold, "/api/health");
  assert.equal(discovered.status, 200, "A cold worker must discover the new API");
  assert.equal(discovered.headers["x-smoke-upstream"], `${newIp}:3000`);
  assert.ok(
    Date.parse(discovered.headers.date) <= Date.parse(warmed.headers.date) + Number(resolver[1]) * 1000,
    "The warm cache expired before the redeploy scenario was ready; this would not exercise partial recovery",
  );
  console.log(`DNS scenario: ${oldIp} -> ${newIp}; cold worker returns 200, four workers connected`);
  await waitWebApi(origin, cold, `${id}-web`);
  // fails if: one worker's first 200 declares recovery while another still calls the old API address (#552).
  for (const [pid, agent] of workers) {
    const response = await request(agent, "/api/health");
    if (response.status !== 200)
      console.log(
        docker("logs", `${id}-web`)
          .split("\n")
          .filter((line) => line.includes('"path":"/api/health"'))
          .join("\n"),
      );
    assert.equal(response.status, 200, `Worker ${pid} returned ${response.status} after the first recovered 200`);
    assert.equal(response.headers["x-smoke-upstream"], `${newIp}:3000`);
  }
  // Cross a second observed DNS expiry, then make several requests on every connection without retrying failures.
  await waitWebApi(origin, cold, `${id}-web`);
  for (let round = 0; round < 5; round++) {
    for (const [pid, agent] of workers) {
      for (const path of ["/api/health", "/api/library/files", "/api/realtime?room=room_smoke"]) {
        const response = await request(agent, path);
        assert.equal(response.status, 200, `Worker ${pid}: ${path} returned ${response.status}`);
        assert.equal(response.headers["x-smoke-worker"], pid, "The TCP connection changed workers");
        assert.equal(response.headers["x-smoke-upstream"], `${newIp}:3000`);
      }
    }
  }
  console.log("All four workers serve 60 requests after a second DNS expiry, without retries");
} finally {
  for (const agent of agents) agent.destroy();
  try {
    // Removal still runs for the resources already created when setup fails partway through.
    spawnSync("docker", ["rm", "-f", "-v", `${id}-web`, `${id}-api`, `${id}-holder`]);
    const removed = spawnSync("docker", ["network", "rm", id], { encoding: "utf8" });
    assert.equal(removed.status, 0, `Could not remove the DNS scenario network: ${removed.stderr}`);
  } finally {
    rmSync(directory, { recursive: true });
  }
}
