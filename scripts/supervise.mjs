// Keeps several development processes running and makes sure none is left behind:
// if one falls, or if this process gets a signal or dies, every descendant is terminated.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * Sends SIGTERM to each process group and waits for all to empty; whoever outlives the deadline gets SIGKILL.
 * @param {number[]} groups
 * @param {number} killAfterMs
 * @returns {Promise<void>}
 */
function terminateGroups(groups, killAfterMs) {
  /** Sends the signal to each group and says whether any still has a process. */
  function signalGroups(signal) {
    let alive = false;
    for (const group of groups) {
      try {
        process.kill(-group, signal);
        alive = true;
      } catch (error) {
        // ESRCH: the group is already gone. EPERM: only zombies are left in it (macOS reports it this way).
        if (error.code !== "ESRCH" && error.code !== "EPERM") throw error;
      }
    }
    return alive;
  }

  return new Promise((resolve) => {
    if (!signalGroups("SIGTERM")) return resolve();
    const forceAt = Date.now() + killAfterMs;
    const poll = setInterval(() => {
      if (signalGroups(Date.now() >= forceAt ? "SIGKILL" : 0)) return;
      clearInterval(poll);
      resolve();
    }, 25);
  });
}

// Watchdog: this same file running in a separate process, tied to the supervisor by a pipe. The pipe closes
// when the supervisor ends in any way, including kill -9, which gives it no chance to react.
if (process.argv[2] === "--watchdog" && process.argv[1] === fileURLToPath(import.meta.url)) {
  const [killAfterMs, ...groups] = process.argv.slice(3).map(Number);
  process.stdin.resume();
  process.stdin.on("close", () => terminateGroups(groups, killAfterMs).then(() => process.exit(0)));
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Processes that launched this one and do not forward the signal they get: the `sh -c` of the package.json
 * script and, above it, the pnpm ones. Stops climbing at the first that is neither (the caller's shell or agent).
 * @returns {number[]}
 */
export function launcherChain() {
  const chain = [];
  let pid = process.ppid;
  while (pid > 1 && chain.length < 8) {
    const ps = spawnSync("ps", ["-o", "ppid=,args=", "-p", String(pid)], { encoding: "utf8" });
    const match = /^\s*(\d+)\s+(.*)$/m.exec(ps.stdout ?? "");
    if (!match) break;
    const [name, firstArg = ""] = match[2].split(" ").map((word) => word.split("/").at(-1));
    const isScriptShell = chain.length === 0 && name === "sh" && firstArg === "-c";
    const isPnpm = name.startsWith("pnpm") || (name === "node" && firstArg.startsWith("pnpm"));
    if (!isScriptShell && !isPnpm) break;
    chain.push(pid);
    pid = Number(match[1]);
  }
  return chain;
}

/**
 * Starts the commands and only lets this process end after all of their descendants are gone.
 *
 * Each command runs in its own process group, and the whole group gets the signal: managers such as
 * pnpm do not forward the signal to the processes they start, and those are the ones holding the ports.
 *
 * - A command that exits on its own, with any code, takes the others down; the exit code is its code, or 1.
 * - SIGINT, SIGTERM and SIGHUP stop all of them, with exit code 0.
 * - The end of any process in `watchPids` (whoever launched this one) also stops all of them, with exit code 0.
 * - Whoever does not exit on SIGTERM within `killAfterMs` gets SIGKILL.
 *
 * @param {{ name: string, command: string, args: string[] }[]} commands
 * @param {{ cwd?: string, killAfterMs?: number, watchPids?: number[] }} [options]
 */
export function supervise(commands, options = {}) {
  const killAfterMs = options.killAfterMs ?? 5000;
  const children = commands.map(({ name, command, args }) => {
    // No stdin: a group outside the foreground cannot read from the terminal.
    const child = spawn(command, args, { cwd: options.cwd, stdio: ["ignore", "inherit", "inherit"], detached: true });
    return { name, child };
  });
  const groups = children.map(({ child }) => child.pid).filter((pid) => pid !== undefined);

  const watchdog = spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), "--watchdog", String(killAfterMs), ...groups.map(String)],
    {
      stdio: ["pipe", "ignore", "ignore"],
      detached: true,
    },
  );
  // The watchdog is a second line of defense: if it cannot start, or exits first and breaks the pipe,
  // the supervisor keeps running and still stops the children itself.
  const withoutWatchdog = () => undefined;
  watchdog.on("error", withoutWatchdog);
  watchdog.stdin.on("error", withoutWatchdog);
  watchdog.unref();
  watchdog.stdin.unref();

  let exitCode;
  function stop(code) {
    if (exitCode !== undefined) return;
    exitCode = code;
    // The direct child may exit before the processes it started; only finish when the groups are empty.
    // `terminateGroups` never rejects, so there is no failure to handle here.
    void terminateGroups(groups, killAfterMs).then(() => process.exit(exitCode));
  }

  for (const { name, child } of children) {
    child.on("error", (error) => {
      console.error(`[dev] ${name} did not start: ${error.message}. Fix it and run again.`);
      stop(1);
    });
    child.on("exit", (code, signal) => {
      if (exitCode !== undefined) return;
      console.error(`[dev] ${name} exited (${signal ?? `code ${code}`}); stopping the others. See its output above.`);
      stop(code || 1);
    });
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop(0));

  const watchPids = options.watchPids ?? [];
  if (watchPids.length > 0) {
    setInterval(() => {
      if (watchPids.every(isAlive)) return;
      console.error("[dev] the process that launched this command exited; stopping.");
      stop(0);
    }, 250).unref();
  }
}
