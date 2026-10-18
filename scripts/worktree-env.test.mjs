import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseEnv } from "node:util";
import {
  applyEnvUpdates,
  infraMode,
  lockPortFor,
  planWorktreeEnv,
  removeInfraCommand,
  withLock,
  writeWorktreeEnv,
} from "./worktree-env.mjs";

const mainEnv = {
  POSTGRES_PORT: "5544",
  REDIS_PORT: "6390",
  PORT: "3110",
  WEB_PORT: "5183",
  API_ORIGIN: "http://localhost:3110",
  API_DATABASE_URL: "postgres://agora:agora@localhost:5544/agora_api",
  REDIS_URL: "redis://localhost:6390",
  TEST_DATABASE_ADMIN_URL: "postgres://agora:agora@localhost:5544/postgres",
  TEST_REDIS_URL: "redis://localhost:6390",
};
const exampleEnv = {
  POSTGRES_PORT: "5432",
  REDIS_PORT: "6379",
  PORT: "3000",
  WEB_PORT: "5173",
  API_ORIGIN: "http://localhost:3000",
  API_DATABASE_URL: "postgres://agora:agora@localhost:5432/agora_api",
  REDIS_URL: "redis://localhost:6379",
  TEST_DATABASE_ADMIN_URL: "postgres://agora:agora@localhost:5432/postgres",
  TEST_REDIS_URL: "redis://localhost:6379",
  QDRANT_PORT: "6333",
  QDRANT_GRPC_PORT: "6334",
  CORE_DATABASE_URL: "postgres://agora:agora@localhost:5432/agora_core",
  CREDENTIALS_DATABASE_URL: "postgres://agora:agora@localhost:5432/agora_credentials",
  QDRANT_URL: "http://localhost:6334",
  TEST_QDRANT_URL: "http://localhost:6334",
  S3_PORT: "7070",
  CONNECTORS_DATABASE_URL: "postgres://agora:agora@localhost:5432/agora_connectors",
  CONNECTORS_S3_ENDPOINT: "http://localhost:7070",
  TEST_S3_URL: "http://agora:agora-local-secret@localhost:7070",
};
const plan = (overrides) =>
  planWorktreeEnv({
    name: "agora-wt-a",
    exampleEnv,
    mainEnv,
    mainComposeFile: "/work/agora/compose.yaml",
    current: { ...exampleEnv },
    reserved: [3110, 5183, 5544, 6390],
    isFree: () => true,
    ownInfra: false,
    ...overrides,
  });

// fails if: a second worktree gets the API or web port the first one already holds
test("two worktrees get API and web ports that differ from each other and from the main checkout", () => {
  const first = plan({ name: "agora-wt-a" });
  const second = plan({ name: "agora-wt-b", reserved: [3110, 5183, 5544, 6390, 3001, 5174] });
  assert.deepEqual([first.PORT, first.WEB_PORT, first.API_ORIGIN], ["3001", "5174", "http://localhost:3001"]);
  assert.deepEqual([second.PORT, second.WEB_PORT, second.API_ORIGIN], ["3002", "5175", "http://localhost:3002"]);
});

// fails if: the login of a worktree sends the browser back to the web port of another checkout
test("the login address follows the worktree's web port", () => {
  assert.equal(plan({ name: "agora-wt-a" }).BETTER_AUTH_URL, "http://localhost:5174/api/auth");
});

// fails if: running the script again moves a worktree whose dev server is already listening on its ports
test("a second run keeps the ports already assigned, even while they are in use", () => {
  const updates = plan({ current: { ...exampleEnv, PORT: "3007", WEB_PORT: "5180" }, isFree: () => false });
  assert.deepEqual([updates.PORT, updates.WEB_PORT], ["3007", "5180"]);
});

// fails if: a new port is handed out while another program listens on it
test("a new port skips the ports in use on the machine", () => {
  const updates = plan({ isFree: (port) => port !== 3001 && port !== 5174 });
  assert.deepEqual([updates.PORT, updates.WEB_PORT], ["3002", "5175"]);
});

// fails if: a worktree in shared mode points at other ports than the main checkout, or compose sees another
// project and recreates the shared containers
test("shared mode copies the infrastructure of the main checkout and its compose file", () => {
  const updates = plan({ current: { ...exampleEnv, COMPOSE_PROJECT_NAME: "agora-wt-a" } });
  assert.deepEqual(
    {
      POSTGRES_PORT: updates.POSTGRES_PORT,
      REDIS_PORT: updates.REDIS_PORT,
      API_DATABASE_URL: updates.API_DATABASE_URL,
      REDIS_URL: updates.REDIS_URL,
      TEST_DATABASE_ADMIN_URL: updates.TEST_DATABASE_ADMIN_URL,
      TEST_REDIS_URL: updates.TEST_REDIS_URL,
      COMPOSE_FILE: updates.COMPOSE_FILE,
    },
    {
      POSTGRES_PORT: "5544",
      REDIS_PORT: "6390",
      API_DATABASE_URL: "postgres://agora:agora@localhost:5544/agora_api",
      REDIS_URL: "redis://localhost:6390",
      TEST_DATABASE_ADMIN_URL: "postgres://agora:agora@localhost:5544/postgres",
      TEST_REDIS_URL: "redis://localhost:6390",
      COMPOSE_FILE: "/work/agora/compose.yaml",
    },
  );
  assert.ok("COMPOSE_PROJECT_NAME" in updates);
  assert.equal(updates.COMPOSE_PROJECT_NAME, undefined);
});

// fails if: a worktree in own mode shares a port or a compose project with the main checkout
test("own mode gets its own compose project, free infrastructure ports and URLs that use them", () => {
  const updates = plan({ ownInfra: true, current: { ...exampleEnv, COMPOSE_FILE: "/work/agora/compose.yaml" } });
  assert.deepEqual(
    {
      COMPOSE_PROJECT_NAME: updates.COMPOSE_PROJECT_NAME,
      POSTGRES_PORT: updates.POSTGRES_PORT,
      REDIS_PORT: updates.REDIS_PORT,
      API_DATABASE_URL: updates.API_DATABASE_URL,
      REDIS_URL: updates.REDIS_URL,
      TEST_DATABASE_ADMIN_URL: updates.TEST_DATABASE_ADMIN_URL,
      TEST_REDIS_URL: updates.TEST_REDIS_URL,
    },
    {
      COMPOSE_PROJECT_NAME: "agora-wt-a",
      POSTGRES_PORT: "5433",
      REDIS_PORT: "6380",
      API_DATABASE_URL: "postgres://agora:agora@localhost:5433/agora_api",
      REDIS_URL: "redis://localhost:6380",
      TEST_DATABASE_ADMIN_URL: "postgres://agora:agora@localhost:5433/postgres",
      TEST_REDIS_URL: "redis://localhost:6380",
    },
  );
  assert.ok("COMPOSE_FILE" in updates);
  assert.equal(updates.COMPOSE_FILE, undefined);
});

// fails if: two worktrees with their own infrastructure both publish Temporal on the same port, or the worker and the
// API of a worktree look for Temporal on another port than the one it publishes (#18)
test("own mode gives Temporal its own ports and points TEMPORAL_ADDRESS at them", () => {
  const updates = plan({ ownInfra: true, reserved: [3110, 5183, 5544, 6390, 7234] });
  assert.deepEqual(
    { port: updates.TEMPORAL_PORT, ui: updates.TEMPORAL_UI_PORT, address: updates.TEMPORAL_ADDRESS },
    { port: "7235", ui: "8234", address: "localhost:7235" },
  );
});

// fails if: a worktree in shared mode starts a second Temporal instead of using the main checkout's
test("shared mode uses the Temporal of the main checkout", () => {
  const updates = plan({
    mainEnv: { ...mainEnv, TEMPORAL_PORT: "7300", TEMPORAL_UI_PORT: "8300", TEMPORAL_ADDRESS: "localhost:7300" },
  });
  assert.deepEqual(
    { port: updates.TEMPORAL_PORT, ui: updates.TEMPORAL_UI_PORT, address: updates.TEMPORAL_ADDRESS },
    { port: "7300", ui: "8300", address: "localhost:7300" },
  );
});

// fails if: two worktrees with their own infrastructure publish Qdrant on the same ports, or the Core and its tests
// look for Qdrant and the Core's database on another port than the worktree publishes (#238)
test("own mode gives Qdrant its own ports and points the Core's addresses at the worktree's infrastructure", () => {
  const updates = plan({ ownInfra: true, reserved: [3110, 5183, 5544, 6390, 6634] });
  assert.deepEqual(
    {
      http: updates.QDRANT_PORT,
      grpc: updates.QDRANT_GRPC_PORT,
      qdrant: updates.QDRANT_URL,
      testQdrant: updates.TEST_QDRANT_URL,
      database: updates.CORE_DATABASE_URL,
    },
    {
      http: "6635",
      grpc: "6834",
      qdrant: "http://localhost:6834/",
      testQdrant: "http://localhost:6834/",
      database: "postgres://agora:agora@localhost:5433/agora_core",
    },
  );
});

// fails if: a worktree in shared mode loses the Core's variables because the main checkout's .env predates them
test("shared mode falls back to the example's Qdrant and Core addresses when the main checkout lacks them", () => {
  const updates = plan({});
  assert.deepEqual(
    { grpc: updates.QDRANT_GRPC_PORT, qdrant: updates.TEST_QDRANT_URL, database: updates.CORE_DATABASE_URL },
    {
      grpc: "6334",
      qdrant: "http://localhost:6334",
      database: "postgres://agora:agora@localhost:5432/agora_core",
    },
  );
});

// fails if: two worktrees with their own infrastructure publish the S3 server on the same port, or the Connectors and
// their tests look for it and for their database on another port than the worktree publishes (#244)
test("own mode gives the S3 server its own port and points the Connectors' addresses at the worktree's infrastructure", () => {
  const updates = plan({ ownInfra: true, reserved: [3110, 5183, 5544, 6390, 9070] });
  assert.deepEqual(
    {
      port: updates.S3_PORT,
      endpoint: updates.CONNECTORS_S3_ENDPOINT,
      test: updates.TEST_S3_URL,
      database: updates.CONNECTORS_DATABASE_URL,
    },
    {
      port: "9071",
      endpoint: "http://localhost:9071/",
      test: "http://agora:agora-local-secret@localhost:9071/",
      database: "postgres://agora:agora@localhost:5433/agora_connectors",
    },
  );
});

// fails if: the credentials vault looks for its database on another Postgres than the worktree's, or a worktree in
// shared mode loses its address because the main checkout's .env predates it (#243)
test("the credentials vault's database follows the worktree's Postgres in both modes", () => {
  assert.deepEqual(
    [plan({ ownInfra: true }).CREDENTIALS_DATABASE_URL, plan({}).CREDENTIALS_DATABASE_URL],
    [
      "postgres://agora:agora@localhost:5433/agora_credentials",
      "postgres://agora:agora@localhost:5432/agora_credentials",
    ],
  );
});

// fails if: the compose project name carries characters compose refuses, or repeats the prefix
for (const [name, project] of [
  ["agora-wt-room-list", "agora-wt-room-list"],
  ["Feat_12 Room", "agora-wt-feat-12-room"],
  ["orca-setup-smoke", "agora-wt-orca-setup-smoke"],
]) {
  test(`the worktree "${name}" becomes the compose project "${project}"`, () => {
    assert.equal(plan({ name, ownInfra: true }).COMPOSE_PROJECT_NAME, project);
  });
}

// fails if: the script loses a variable it does not manage, such as a personal API key
test("updates rewrite their own lines, drop removed keys and leave every other line as it was", () => {
  const text = [
    "# Ports published by docker compose",
    "POSTGRES_PORT=5432",
    "OPENAI_API_KEY='sk-keep-me'",
    "COMPOSE_PROJECT_NAME=agora-wt-a",
    "PORT=3000",
    "",
  ].join("\n");
  const result = applyEnvUpdates(text, {
    POSTGRES_PORT: "5544",
    PORT: "3001",
    COMPOSE_PROJECT_NAME: undefined,
    COMPOSE_FILE: "/work/agora/compose.yaml",
  });
  assert.equal(
    result,
    [
      "# Ports published by docker compose",
      "POSTGRES_PORT=5544",
      "OPENAI_API_KEY='sk-keep-me'",
      "PORT=3001",
      "",
      "# Set by scripts/worktree-env.mjs",
      "COMPOSE_FILE=/work/agora/compose.yaml",
      "",
    ].join("\n"),
  );
});

// fails if: running the script twice keeps appending lines to .env
test("applying the same updates twice leaves the file unchanged", () => {
  const updates = { PORT: "3001", COMPOSE_FILE: "/work/agora/compose.yaml" };
  const once = applyEnvUpdates("PORT=3000\n", updates);
  assert.equal(applyEnvUpdates(once, updates), once);
});

// fails if: a repeated key keeps its old line, which wins when .env is loaded
test("a key repeated in the file ends up on a single line with the new value", () => {
  assert.equal(
    applyEnvUpdates("PORT=3000\nLOG_LEVEL=info\nPORT=3000\n", { PORT: "3001" }),
    "PORT=3001\nLOG_LEVEL=info\n",
  );
});

// fails if: switching modes stacks a second "Set by" header in .env
test("a later run that adds another key reuses the header it wrote before", () => {
  const shared = applyEnvUpdates("PORT=3000\n", { COMPOSE_FILE: "/work/agora/compose.yaml" });
  const own = applyEnvUpdates(shared, { COMPOSE_FILE: undefined, COMPOSE_PROJECT_NAME: "agora-wt-a" });
  assert.equal(own, "PORT=3000\n\n# Set by scripts/worktree-env.mjs\nCOMPOSE_PROJECT_NAME=agora-wt-a\n");
});

// fails if: a COMPOSE_PROJECT_NAME inherited from the shell makes --remove-infra delete another worktree's containers
test("removing the infrastructure names the project of this worktree and ignores compose variables from the shell", () => {
  const { args, env } = removeInfraCommand(
    { COMPOSE_PROJECT_NAME: "agora-wt-a" },
    { PATH: "/usr/bin", COMPOSE_PROJECT_NAME: "agora-wt-b", COMPOSE_FILE: "/work/b/compose.yaml" },
  );
  assert.deepEqual(args, ["compose", "--project-name", "agora-wt-a", "down", "--volumes", "--remove-orphans"]);
  assert.deepEqual(env, { PATH: "/usr/bin" });
});

// fails if: --shared forgets the containers of its own infrastructure, leaving them behind for good
test("a worktree with its own infrastructure refuses --shared until that infrastructure is removed", () => {
  assert.throws(() => infraMode({ COMPOSE_PROJECT_NAME: "agora-wt-a" }, ["--shared"]), /bun run worktree:remove-infra/);
});

for (const [label, current, args, own] of [
  ["a fresh worktree is shared", {}, [], false],
  ["--own-infra switches a shared worktree", { COMPOSE_FILE: "/work/agora/compose.yaml" }, ["--own-infra"], true],
  ["a later run without options keeps its own infrastructure", { COMPOSE_PROJECT_NAME: "agora-wt-a" }, [], true],
  ["--shared on a shared worktree stays shared", { COMPOSE_FILE: "/work/agora/compose.yaml" }, ["--shared"], false],
]) {
  test(`infrastructure mode: ${label}`, () => {
    assert.equal(infraMode(current, args), own);
  });
}

// fails if: after --remove-infra the worktree still counts as having its own infrastructure, so --shared is refused forever
test("after its own infrastructure is removed, the worktree may switch back to shared", () => {
  const { envUpdates } = removeInfraCommand({ COMPOSE_PROJECT_NAME: "agora-wt-a" }, {});
  const text = applyEnvUpdates("PORT=3001\nCOMPOSE_PROJECT_NAME=agora-wt-a\n", envUpdates);
  assert.equal(infraMode(parseEnv(text), ["--shared"]), false);
});

const inTempDir = async (fn) => {
  const dir = mkdtempSync(join(tmpdir(), "worktree-env-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Listens on a port the OS picks, as another holder of the lock would, and returns the port and a close function. */
const holdPort = () =>
  new Promise((resolve) => {
    const server = createServer();
    server.listen({ port: 0, host: "127.0.0.1" }, () =>
      resolve({ port: server.address().port, close: () => new Promise((done) => server.close(done)) }),
    );
  });

// fails if: two clones of the repository share one lock, or one clone gets a different lock on each run
test("each clone gets its own lock port, the same on every run, outside the ports the script hands out", () => {
  const first = lockPortFor("/work/agora/.git");
  assert.equal(lockPortFor("/work/agora/.git"), first);
  assert.notEqual(lockPortFor("/other/agora/.git"), first);
  assert.ok(first >= 40000 && first < 50000);
});

// fails if: two worktrees prepared at the same time read the free ports before either writes, and get the same ones
test("a second holder of the lock waits until the first one releases it", async () => {
  const { port, close } = await holdPort();
  await close();
  const order = [];
  let release;
  const first = withLock(port, async () => {
    order.push("first start");
    await new Promise((resolve) => {
      release = resolve;
    });
    order.push("first end");
  });
  const second = withLock(port, async () => {
    order.push("second start");
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  release();
  await Promise.all([first, second]);
  assert.deepEqual(order, ["first start", "first end", "second start"]);
});

// fails if: a run that pauses for a while loses the lock to another run, and both get the same ports
test("a lock held by a running process is never taken over", async () => {
  const holder = await holdPort();
  try {
    let ran = false;
    await assert.rejects(
      withLock(
        holder.port,
        async () => {
          ran = true;
        },
        { timeoutMs: 300 },
      ),
      /still held/,
    );
    assert.equal(ran, false);
  } finally {
    await holder.close();
  }
});

// fails if: a run killed while holding the lock blocks every later run
test("the lock of a process that was killed is free again", async () => {
  const { port, close } = await holdPort();
  await close();
  const child = spawn(
    process.execPath,
    ["-e", `require("node:net").createServer().listen(${port}, "127.0.0.1", () => console.log("ready"))`],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise((resolve) => child.stdout.once("data", resolve));
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await exited;
  let ran = false;
  await withLock(
    port,
    async () => {
      ran = true;
    },
    { timeoutMs: 2000 },
  );
  assert.equal(ran, true);
});

// fails if: the real reservation of ports writes .env without taking the shared lock
test("writing the worktree .env waits for the shared lock", () =>
  inTempDir(async (dir) => {
    const envFile = join(dir, ".env");
    writeFileSync(envFile, "PORT=3000\n");
    const holder = await holdPort();
    try {
      await assert.rejects(
        writeWorktreeEnv({
          lockPort: holder.port,
          lockTimeoutMs: 300,
          envFile,
          reservedPorts: () => [],
          plan: () => ({ PORT: "3001" }),
        }),
        /still held/,
      );
    } finally {
      await holder.close();
    }
    assert.equal(readFileSync(envFile, "utf8"), "PORT=3000\n");
  }));

// fails if: a program that connects to the lock port and stays connected keeps the run from ever finishing
test("the lock is released even while a client stays connected to its port", async () => {
  const { port, close } = await holdPort();
  await close();
  let client;
  const released = withLock(port, async () => {
    client = connect(port, "127.0.0.1");
    await new Promise((resolve) => client.once("connect", resolve));
  });
  try {
    const outcome = await Promise.race([
      released.then(() => "released"),
      new Promise((resolve) => setTimeout(() => resolve("stuck"), 1000)),
    ]);
    assert.equal(outcome, "released");
  } finally {
    client?.destroy();
    await released;
  }
});
