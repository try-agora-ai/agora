import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { machineEnv } from "./config.ts";

// The processes of the end-to-end run (#23): each one in a process group of its own, so stopping it by its PID also
// stops what it spawned (Vite's esbuild, the worker's bundler) and nothing else on the machine.

export const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

export type Service = { name: string; process: ChildProcess; output: () => string };

/** A TCP port nobody listens on right now. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/**
 * Starts `node <args>` in `dir`, with only `env` (plus PATH and HOME): nothing of the machine's `.env` leaks in.
 * The last lines of its output are kept for the error that names it.
 */
export function startService(name: string, dir: string, args: string[], env: Record<string, string>): Service {
  const child = spawn(process.execPath, args, {
    cwd: new URL(dir, `file://${repoRoot}`).pathname,
    env: { ...machineEnv(), ...env },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const keep = (chunk: Buffer) => {
    output = (output + chunk.toString("utf8")).slice(-20_000);
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  return { name, process: child, output: () => output };
}

/** Resolves once `ready` says so, or rejects with the service's output when it exits or `timeoutMs` passes. */
export async function waitUntil(service: Service, ready: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (service.process.exitCode !== null || service.process.signalCode !== null) {
      throw new Error(`${service.name} exited before it was ready:\n${service.output()}`);
    }
    if (await ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${service.name} was not ready after ${timeoutMs} ms:\n${service.output()}`);
}

/** Whether `url` answers at all, with any status. */
export const answers = (url: string) => () =>
  fetch(url, { signal: AbortSignal.timeout(2_000) }).then(
    () => true,
    () => false,
  );

/** Sends `signal` to the service's process group and waits for its main process to exit. */
export async function stopService(service: Service, signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
  const { process: child } = service;
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try {
    process.kill(-child.pid, signal);
  } catch {
    return; // the group is gone already
  }
  const late = setTimeout(() => {
    if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
  }, 15_000);
  await exited;
  clearTimeout(late);
}
