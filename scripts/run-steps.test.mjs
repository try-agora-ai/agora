import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { runSteps } from "./run-steps.mjs";

const runner = new URL("./run-steps.mjs", import.meta.url).href;
const step = (name, source) => ({ name, command: [process.execPath, "-e", source] });
function run(steps, concurrency = 2) {
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { runSteps } from ${JSON.stringify(runner)};
    process.exitCode = await runSteps(${JSON.stringify(steps)}, ${concurrency}) ? 0 : 1;
  `,
    ],
    { encoding: "utf8" },
  );
}

// fails if: a failed child is accepted or its diagnostic output disappears
test("a failing step exits unsuccessfully and shows stdout and stderr", () => {
  const result = run([
    step("broken", 'console.log("before failure"); console.error("failure detail"); process.exit(7)'),
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /before failure/);
  assert.match(result.stdout, /failure detail/);
  assert.match(result.stdout, /FAIL broken/);
});

// fails if: successful steps fail the batch or any step loses its elapsed time
test("every successful and failed step reports elapsed seconds", () => {
  const result = run([step("first", ""), step("second", "process.exit(1)")]);
  assert.match(result.stdout, /ok first \(\d+\.\d{2}s\)/);
  assert.match(result.stdout, /FAIL second \(\d+\.\d{2}s\)/);
  assert.equal(run([step("success", "")]).status, 0);
});

// fails if: serial execution deadlocks independent steps or output interleaves across steps
test("parallel steps keep their output in complete blocks", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { runSteps } from ${JSON.stringify(runner)};
    const server = (await import('node:net')).createServer(socket => socket.end());
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const steps = [
      { name: 'waiting', command: [process.execPath, '-e',
        "console.log('waiting-start'); require('node:net').connect(" + port + ", '127.0.0.1').on('end', () => console.log('waiting-end'))"] },
      { name: 'independent', command: [process.execPath, '-e', "console.log('independent-start'); console.log('independent-end')"] }
    ];
    // The first step's connection is released only when the second step finishes.
    server.removeAllListeners('connection');
    let connection;
    let finished = false;
    server.on('connection', socket => { connection = socket; if (finished) socket.end(); });
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = chunk => {
      if (chunk.includes('ok independent')) { finished = true; connection?.end(); }
      return write(chunk);
    };
    const ok = await runSteps(steps, 2);
    server.close();
    process.exitCode = ok ? 0 : 1;
  `,
    ],
    { encoding: "utf8", timeout: 3000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /independent-start\nindependent-end\n\nok independent/);
  assert.match(result.stdout, /waiting-start\nwaiting-end\n\nok waiting/);
});

// fails if: an invalid limit silently skips the entire verification
test("zero, negative and fractional concurrency are rejected", async () => {
  for (const limit of [0, -1, 1.5, Number.NaN]) {
    await assert.rejects(() => runSteps([], limit), /positive integer/);
  }
});

// fails if: a worker starts above the limit, fails to refill a slot or returns before every child finishes
test("the scheduler bounds active commands and waits for the whole batch", async () => {
  const pending = Array.from({ length: 3 }, () => Promise.withResolvers());
  const started = [];
  const result = runSteps([{ name: "a" }, { name: "b" }, { name: "c" }], 2, (task) => {
    started.push(task.name);
    return pending[started.length - 1].promise;
  });
  assert.deepEqual(started, ["a", "b"]);
  pending[1].resolve({ code: 1, output: "failure" });
  await new Promise(setImmediate);
  assert.deepEqual(started, ["a", "b", "c"]);
  let finished = false;
  const observed = result.then(() => {
    finished = true;
  });
  pending[2].resolve({ code: 0, output: "done" });
  await new Promise(setImmediate);
  assert.equal(finished, false);
  pending[0].resolve({ code: 0, output: "done" });
  await observed;
  assert.equal(await result, false);
});

// fails if: a missing executable or a signal is mistaken for successful completion
test("spawn failures and terminated children fail with diagnostics", () => {
  const missing = run([{ name: "missing", command: ["/agora-nonexistent-executable"] }]);
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /ENOENT/);
  assert.equal(run([step("killed", "process.kill(process.pid, 'SIGTERM')")]).status, 1);
});
