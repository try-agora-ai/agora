import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createConnection, createServer as tcpServer } from "node:net";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  answers,
  apiOrigin,
  apiReady,
  connectorsReady,
  reservePort,
  startProgram,
  startService,
  stopService,
  waitUntil,
} from "./processes.ts";

// fails if: readiness starts after an early exit and only listens for a future exit event
test("startup rejects a process that has already exited", async () => {
  const service = startService("api", ".", ["-e", "process.exit(7)"], {});
  try {
    await once(service.process, "exit");
    await assert.rejects(
      waitUntil(service, async () => true, 2_000),
      /api exited before it was ready.*code=7/s,
    );
  } finally {
    await stopService(service);
  }
});

// fails if: a deadline cannot reject a stuck probe, or startup listeners survive rejection and success
test("startup deadlines and spawn errors reject and remove their event listeners", async () => {
  const service = startService("api", ".", ["-e", "setInterval(() => {}, 1000)"], {});
  const failure = startProgram("missing api", "/agora-e2e-no-such-program", ".", [], {});
  let finishProbe: ((ready: boolean) => void) | undefined;
  try {
    await assert.rejects(
      waitUntil(failure, async () => false, 2_000),
      /missing api failed to start/,
    );
    const pending = waitUntil(
      service,
      () =>
        new Promise<boolean>((resolve) => {
          finishProbe = resolve;
        }),
      50,
    );
    await assert.rejects(pending, /api was not ready after 50 ms/);
    assert.equal(service.process.listenerCount("exit"), 0);
    assert.equal(service.process.listenerCount("error"), 0);
    finishProbe?.(true);
    await waitUntil(service, async () => true, 2_000);
    assert.equal(service.process.listenerCount("exit"), 0);
    assert.equal(service.process.listenerCount("error"), 0);
  } finally {
    finishProbe?.(false);
    await stopService(service);
    await stopService(failure);
  }
});

// fails if: a client probing a reserved port prevents the socket handoff and teardown from completing
test("a connection to a reserved port cannot hold its release open", async () => {
  const reservation = await reservePort();
  const client = createConnection({ port: reservation.port, host: "127.0.0.1" });
  try {
    await once(client, "connect");
    assert.equal(await Promise.race([reservation.release().then(() => "released"), delay(500, "blocked")]), "released");
  } finally {
    client.destroy();
    await reservation.release();
  }
});

// fails if: a pending HTTP probe delays reporting the process's exit until the startup timeout
test("startup reports exit even while its readiness probe is pending", async () => {
  const service = startService("api", ".", ["-e", "setInterval(() => {}, 1000)"], {});
  let finishProbe: ((ready: boolean) => void) | undefined;
  try {
    const result = waitUntil(
      service,
      () =>
        new Promise<boolean>((resolve) => {
          finishProbe = resolve;
          service.process.kill("SIGTERM");
        }),
      2_000,
    ).then(
      () => "ready",
      (error: Error) => error.message,
    );
    assert.match(
      await Promise.race([result, delay(500, "probe still pending")]),
      /api exited before it was ready.*signal=SIGTERM/s,
    );
  } finally {
    finishProbe?.(false);
    await stopService(service);
  }
});

// fails if: held ports are reused, or releasing reservations leaks a listener and prevents the real bind
test("reservations stay unique and release every socket, including repeated cleanup", async () => {
  const first = await reservePort();
  const second = await reservePort();
  const listeners = [tcpServer(), tcpServer()];
  try {
    assert.notEqual(first.port, second.port);
    await first.release();
    await first.release();
    await second.release();
    await assert.doesNotReject(() =>
      Promise.all(
        listeners.map(
          (listener, index) =>
            new Promise<void>((resolve, reject) => {
              listener.once("error", reject);
              listener.listen(index === 0 ? first.port : second.port, "127.0.0.1", resolve);
            }),
        ),
      ),
    );
    assert.equal(
      listeners.every((listener) => listener.listening),
      true,
    );
  } finally {
    await Promise.all(listeners.map((listener) => new Promise<void>((resolve) => listener.close(() => resolve()))));
    await first.release();
    await second.release();
  }
});

for (const scenario of [
  {
    name: "the API's healthy response",
    status: 200,
    body: '{"status":"ok","dependencies":{"postgres":"up","redis":"up"}}',
    log: true,
    ready: true,
  },
  { name: "the vault's healthy response", status: 200, body: '{"status":"ok"}', log: true, ready: false },
  {
    name: "a failed HTTP status",
    status: 503,
    body: '{"status":"ok","dependencies":{"postgres":"up","redis":"up"}}',
    log: true,
    ready: false,
  },
  {
    name: "a failed dependency",
    status: 200,
    body: '{"status":"ok","dependencies":{"postgres":"up","redis":"down"}}',
    log: true,
    ready: false,
  },
  {
    name: "an unhealthy status",
    status: 200,
    body: '{"status":"starting","dependencies":{"postgres":"up","redis":"up"}}',
    log: true,
    ready: false,
  },
  {
    name: "a failed Postgres dependency",
    status: 200,
    body: '{"status":"ok","dependencies":{"postgres":"down","redis":"up"}}',
    log: true,
    ready: false,
  },
  { name: "an invalid health body", status: 200, body: "not JSON", log: true, ready: false },
  {
    name: "a listener without the API's startup record",
    status: 200,
    body: '{"status":"ok","dependencies":{"postgres":"up","redis":"up"}}',
    log: false,
    ready: false,
  },
]) {
  // fails if: HTTP success alone replaces the API's own bind record and healthy dependency response
  test(`API readiness checks ${scenario.name}`, async () => {
    const occupied = await reservePort();
    await occupied.release();
    const api = startService(
      "api",
      ".",
      [
        "-e",
        `
      const server = require("node:http").createServer((req, res) => {
        res.writeHead(${scenario.status}); res.end(${JSON.stringify(scenario.body)});
      });
      server.listen(Number(process.env.PORT), "127.0.0.1", () => {
        console.log('{');
        console.log(JSON.stringify({ msg: "api listening", port: 0 }));
        console.log(JSON.stringify({ msg: "api listening", port: 0.5 }));
        console.log(JSON.stringify({ msg: "another service listening", port: server.address().port }));
        if (${scenario.log}) console.log(JSON.stringify({ msg: "api listening", port: server.address().port }));
        console.log("fixture started");
      });
    `,
      ],
      { PORT: String(occupied.port) },
    );
    try {
      await waitUntil(api, async () => api.output().includes("fixture started"), 2_000);
      const probe = apiReady(api);
      await assert.doesNotReject(async () => assert.equal(await probe(), scenario.ready));
      if (scenario.status !== 200) assert.match(probe.describe?.() ?? "", /HTTP 503/);
      if (scenario.log) {
        assert.match(apiOrigin(api) ?? "", /^http:\/\/127\.0\.0\.1:[1-9]\d*$/);
        assert.equal(apiOrigin(api), `http://127.0.0.1:${occupied.port}`);
        assert.equal(
          await answers(apiOrigin(api) ?? "", {
            service: api,
            listening: "not emitted by this process",
            accepts: async () => true,
          })(),
          false,
        );
      } else assert.equal(apiOrigin(api), undefined);
    } finally {
      await stopService(api);
      await occupied.release();
    }
  });
}

// fails if: selecting a port releases it before its service starts, letting a second service take it
test("an allocated port cannot be bound by another service before startup", async () => {
  const reservation = await reservePort();
  const intruder = tcpServer();
  try {
    await assert.rejects(
      new Promise<void>((resolve, reject) => {
        intruder.once("error", reject);
        intruder.listen(reservation.port, "127.0.0.1", resolve);
      }),
      { code: "EADDRINUSE" },
    );
  } finally {
    await new Promise<void>((resolve) => intruder.close(() => resolve()));
    await reservation.release();
  }
});

// fails if: a pre-bind startup log and the Core/vault health body pass the Connectors probe
test("Connectors readiness refuses another service despite its startup log", async () => {
  const wrong = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"status":"ok"}');
  });
  wrong.listen(0, "127.0.0.1");
  await once(wrong, "listening");
  const address = wrong.address();
  assert.ok(address && typeof address === "object");
  const connectors = startService(
    "connectors",
    ".",
    [
      "-e",
      `
    console.log(JSON.stringify({msg: "connectors started"}));
    setInterval(() => {}, 1000);
  `,
    ],
    {},
  );
  try {
    await waitUntil(connectors, async () => connectors.output().includes("connectors started"), 2_000);
    const probe = connectorsReady(connectors, `http://127.0.0.1:${address.port}`);
    assert.equal(await probe(), false);
    assert.match(probe.describe(), /service identity or health did not match/);
  } finally {
    await stopService(connectors);
    wrong.closeAllConnections();
    await new Promise<void>((resolve) => wrong.close(() => resolve()));
  }
});

// fails if: Connectors readiness depends on info output that LOG_LEVEL=warn suppresses
test("Connectors readiness accepts its own healthy service without info logs", async () => {
  const connectors = startService(
    "connectors",
    ".",
    [
      "-e",
      `
    require("node:http").createServer((_req, res) => {
      res.end(JSON.stringify({status: "ok", service: "connectors"}));
    }).listen(0, "127.0.0.1", function () { console.log(this.address().port); });
  `,
    ],
    {},
  );
  try {
    await waitUntil(connectors, async () => /^\d+\s*$/.test(connectors.output()), 2_000);
    assert.equal(await connectorsReady(connectors, `http://127.0.0.1:${connectors.output().trim()}`)(), true);
  } finally {
    await stopService(connectors);
  }
});

for (const scenario of [
  { name: "an unhealthy Connectors", status: 200, body: '{"status":"starting","service":"connectors"}' },
  { name: "an HTTP failure", status: 503, body: '{"status":"ok","service":"connectors"}' },
]) {
  // fails if: the Connectors identity alone hides failed health or HTTP status
  test(`Connectors readiness rejects ${scenario.name}`, async () => {
    const connectors = startService(
      "connectors",
      ".",
      [
        "-e",
        `
      require("node:http").createServer((_req, res) => {
        res.writeHead(${scenario.status}); res.end(${JSON.stringify(scenario.body)});
      }).listen(0, "127.0.0.1", function () { console.log(this.address().port); });
    `,
      ],
      {},
    );
    try {
      await waitUntil(connectors, async () => /^\d+\s*$/.test(connectors.output()), 2_000);
      assert.equal(await connectorsReady(connectors, `http://127.0.0.1:${connectors.output().trim()}`)(), false);
    } finally {
      await stopService(connectors);
    }
  });
}

// fails if: reserving IPv4 only lets localhost's IPv6 listener reuse the same port
test("a reservation excludes both IPv4 and IPv6 loopback listeners", async () => {
  const reservation = await reservePort();
  try {
    for (const host of ["127.0.0.1", "::1"]) {
      const intruder = tcpServer();
      try {
        await assert.rejects(
          new Promise<void>((resolve, reject) => {
            intruder.once("error", reject);
            intruder.listen(reservation.port, host, resolve);
          }),
          { code: "EADDRINUSE" },
        );
      } finally {
        await new Promise<void>((resolve) => intruder.close(() => resolve()));
      }
    }
  } finally {
    await reservation.release();
  }
});

// fails if: the vault occupying the API's port is accepted just because HTTP answers
test("readiness refuses the wrong service on a deterministically occupied port", async () => {
  const vault = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"status":"ok"}');
  });
  vault.listen(0, "127.0.0.1");
  await once(vault, "listening");
  const address = vault.address();
  assert.ok(address && typeof address === "object");
  const api = startService(
    "api",
    ".",
    [
      "-e",
      `
      console.log(JSON.stringify({msg: "api listening", port: ${address.port}}));
      require("node:http").createServer().listen(${address.port}, "127.0.0.1");
    `,
    ],
    {},
  );
  try {
    await once(api.process, "close");
    assert.equal(apiOrigin(api), `http://127.0.0.1:${address.port}`);
    const probe = apiReady(api);
    assert.equal(await probe(), false);
    assert.match(probe.describe(), /service identity or health did not match/);
    await assert.rejects(waitUntil(api, probe, 2_000), /api exited before it was ready.*code=1/s);
    assert.match(api.output(), /EADDRINUSE/);
  } finally {
    await stopService(api);
    vault.closeAllConnections();
    await new Promise<void>((resolve) => vault.close(() => resolve()));
  }
});

// fails if: a successful probe hides the service exiting while that probe is in flight
test("startup rejects a service that exits during a successful readiness probe", async () => {
  const service = startService("api", ".", ["-e", "process.stdin.resume(); setInterval(() => {}, 1000)"], {});
  try {
    await assert.rejects(
      waitUntil(
        service,
        async () => {
          const exited = once(service.process, "exit");
          service.process.kill("SIGTERM");
          await exited;
          return true;
        },
        2_000,
      ),
      /api exited before it was ready.*signal=SIGTERM/s,
    );
  } finally {
    await stopService(service);
  }
});

const groupAlive = (groupId: number) => {
  try {
    process.kill(-groupId, 0);
    return true;
  } catch {
    return false;
  }
};

// A parent that starts a child in its process group and exits at once, leaving the child behind.
const ORPHANING_PARENT = [
  "-e",
  'const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); child.unref(); console.log(child.pid);',
];

// fails if: stopService returns because the main process is gone while what it spawned still runs (review of #236)
test("stopping a service whose main process already exited also stops what it spawned", async () => {
  const service = startService("orphaning parent", ".", ORPHANING_PARENT, {});
  const groupId = service.process.pid;
  assert.ok(groupId);
  try {
    await new Promise<void>((resolve) => service.process.once("exit", () => resolve()));
    assert.equal(groupAlive(groupId), true);

    await stopService(service);

    assert.equal(groupAlive(groupId), false);
  } finally {
    if (groupAlive(groupId)) process.kill(-groupId, "SIGKILL");
  }
});
