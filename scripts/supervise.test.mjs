// Tests the `bun run dev` supervisor with fake processes that imitate `bun run --cwd <package> dev`:
// a wrapper that does not forward the signal and a grandchild that is the one actually holding the port.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const superviseUrl = new URL("./supervise.mjs", import.meta.url).href;
const cwd = fileURLToPath(new URL("./", import.meta.url));

// The grandchild inherits stdout and stays alive until it is killed.
const grandchild = `setInterval(() => {}, 1000); console.log("grandchild " + process.pid);`;

/** Wrapper that starts a grandchild and, if `exitCode` is given, falls with that code on SIGUSR2. */
function wrapper(name, exitCode) {
  const fall =
    exitCode === undefined
      ? ""
      : `process.on("SIGUSR2", () => process.exit(${exitCode})); console.log("wrapper " + process.pid);`;
  const source = `
    ${fall}
    require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "inherit" });
  `;
  return { name, command: process.execPath, args: ["-e", source] };
}

/** Starts the supervisor in a separate process and follows its stdout, which closes when the last descendant dies. */
function startSupervisor(commands, options = {}) {
  const source = `const { supervise } = await import(${JSON.stringify(superviseUrl)}); supervise(${JSON.stringify(commands)}, ${JSON.stringify(options)});`;
  const supervisor = spawn(process.execPath, ["--input-type=module", "-e", source], {
    cwd,
    stdio: ["ignore", "pipe", "inherit"],
  });

  let output = "";
  const waiters = [];
  const grandchildren = () => [...output.matchAll(/^grandchild (\d+)$/gm)].map((match) => Number(match[1]));
  supervisor.stdout.setEncoding("utf8");
  supervisor.stdout.on("data", (chunk) => {
    output += chunk;
    for (const waiter of waiters.splice(0)) waiter();
  });

  const exited = new Promise((resolve) => supervisor.on("exit", (code, signal) => resolve({ code, signal })));
  const outputClosed = new Promise((resolve) => supervisor.stdout.on("close", resolve));

  return {
    supervisor,
    grandchildren,
    /** Waits for the `count` grandchildren to report they are up. */
    async ready(count) {
      while (grandchildren().length < count) await new Promise((resolve) => waiters.push(resolve));
    },
    /** Makes the wrapper created with `exitCode` fall. */
    fall() {
      const match = /^wrapper (\d+)$/m.exec(output);
      assert.ok(match, "the wrapper did not report its pid");
      process.kill(Number(match[1]), "SIGUSR2");
    },
    /**
     * Waits for the supervisor to exit and every descendant to close stdout. Has a deadline: if someone is
     * left, it returns anyway and the assertion names who stayed.
     */
    async finished() {
      let timer;
      const deadline = new Promise((resolve) => {
        timer = setTimeout(resolve, 8000, { code: "still running" });
      });
      const result = await Promise.race([Promise.all([exited, outputClosed]).then(([exit]) => exit), deadline]);
      clearTimeout(timer);
      // A dead process stays in the table until whoever inherited it reaps it; wait for that too.
      const giveUpAt = Date.now() + 2000;
      while (grandchildren().some(isAlive) && Date.now() < giveUpAt) await new Promise((r) => setTimeout(r, 10));
      return result;
    },
  };
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Checks that nobody is left and, if someone is, cleans up before failing. */
function expectNoSurvivors(run) {
  const survivors = run.grandchildren().filter(isAlive);
  for (const pid of survivors) process.kill(pid, "SIGKILL");
  if (isAlive(run.supervisor.pid)) run.supervisor.kill("SIGKILL");
  assert.deepEqual(survivors, [], "processes still alive after the supervisor ended");
}

// fails if: one process falling leaves the other (or its grandchild) running, or the command exits with 0
test("when one process falls, the other is terminated and the exit code is non-zero", async () => {
  const run = startSupervisor([wrapper("stays"), wrapper("falls", 3)]);
  await run.ready(2);

  run.fall();
  const { code } = await run.finished();

  expectNoSurvivors(run);
  assert.equal(code, 3);
});

// fails if: a process that exits on its own with 0 is treated as success of the command
test("a process that exits on its own with code 0 also takes everything down, with exit code 1", async () => {
  const run = startSupervisor([wrapper("stays"), wrapper("exits", 0)]);
  await run.ready(2);

  run.fall();
  const { code } = await run.finished();

  expectNoSurvivors(run);
  assert.equal(code, 1);
});

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  // fails if: the signal only reaches the wrapper and the grandchild keeps holding the port
  test(`${signal} on the supervisor terminates every descendant and exits with 0`, async () => {
    const run = startSupervisor([wrapper("a"), wrapper("b")]);
    await run.ready(2);

    run.supervisor.kill(signal);
    const { code } = await run.finished();

    expectNoSurvivors(run);
    assert.equal(code, 0);
  });
}

// fails if: the supervisor dying with no chance to react (kill -9, parent gone) leaves descendants alive
test("SIGKILL on the supervisor still terminates every descendant", async () => {
  const run = startSupervisor([wrapper("a"), wrapper("b")]);
  await run.ready(2);

  run.supervisor.kill("SIGKILL");
  await run.finished();

  expectNoSurvivors(run);
});

// fails if: a descendant that ignores SIGTERM keeps the command stuck or outlives it
test("a descendant that ignores SIGTERM is force-killed after the deadline", async () => {
  const stubborn = `process.on("SIGTERM", () => {}); ${grandchild}`;
  const run = startSupervisor([{ name: "stubborn", command: process.execPath, args: ["-e", stubborn] }], {
    killAfterMs: 200,
  });
  await run.ready(1);

  run.supervisor.kill("SIGTERM");
  const { code } = await run.finished();

  expectNoSurvivors(run);
  assert.equal(code, 0);
});

// fails if: the death of whoever launched the command (`bun run`, killed with -9) leaves it all running
test("the end of a watched process terminates every descendant and exits with 0", async () => {
  const launcher = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const launcherExited = new Promise((resolve) => launcher.on("exit", resolve));
  const run = startSupervisor([wrapper("a"), wrapper("b")], { watchPids: [launcher.pid] });
  await run.ready(2);

  launcher.kill("SIGKILL");
  await launcherExited;
  const { code } = await run.finished();

  expectNoSurvivors(run);
  assert.equal(code, 0);
});

// fails if: `launcherChain` stops at the `bun run` process, so killing `bun run dev` with -9 is never noticed
test("launcherChain, under a bun run script shaped like dev, returns the bun run process", async () => {
  const dir = mkdtempSync(join(tmpdir(), "launcher-chain-"));
  try {
    writeFileSync(
      join(dir, "probe.mjs"),
      `const { launcherChain } = await import(${JSON.stringify(superviseUrl)}); console.log(JSON.stringify(launcherChain()));`,
    );
    // The same shape as the root `dev` script; bun runs it in its own shell, with no `sh -c` in between.
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { probe: "true && node probe.mjs" } }));

    const launcher = spawn("bun", ["run", "probe"], { cwd: dir, stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    launcher.stdout.setEncoding("utf8");
    launcher.stdout.on("data", (chunk) => {
      output += chunk;
    });
    const code = await new Promise((resolve) => launcher.on("exit", resolve));
    assert.equal(code, 0);

    assert.deepEqual(JSON.parse(output.trim().split("\n").at(-1)), [launcher.pid]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
