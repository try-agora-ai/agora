import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { machineEnv } from "./config.ts";

// The processes of the end-to-end run (#23): each one in a process group of its own, so stopping it by its PID also
// stops what it spawned (Vite's esbuild, the worker's bundler) and nothing else on the machine.

export const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

export type Service = { name: string; process: ChildProcess; output: () => string };

/** A TCP port nobody listens on right now. */
export async function freePort(): Promise<number> {
  const reservation = await reservePort();
  await reservation.release();
  return reservation.port;
}

/** Holds an OS-assigned port until its caller hands it to a service, or tears down a failed startup. */
export function reservePort(): Promise<{ port: number; release: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", reject);
    // #576: dual-stack wildcard also reserves IPv6 localhost, which Vite may choose over IPv4.
    server.listen(0, "::", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      let released: Promise<void> | undefined;
      resolve({ port, release: () => (released ??= new Promise<void>((done) => server.close(() => done()))) });
    });
  });
}

/**
 * Starts `node <args>` in `dir`, with only `env` (plus PATH and HOME): nothing of the machine's `.env` leaks in.
 * The last lines of its output are kept for the error that names it.
 */
export function startService(name: string, dir: string, args: string[], env: Record<string, string>): Service {
  return startProgram(name, process.execPath, dir, args, env);
}

/** Starts `program <args>` as `startService` starts Node: a native binary, such as the Core's (#261). */
export function startProgram(
  name: string,
  program: string,
  dir: string,
  args: string[],
  env: Record<string, string>,
): Service {
  const child = spawn(program, args, {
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
export function waitUntil(
  service: Service,
  ready: (() => Promise<boolean>) & { describe?: () => string },
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let poll: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(poll);
      service.process.off("exit", exited);
      service.process.off("error", failed);
      if (error) reject(error);
      else resolve();
    };
    const exited = () =>
      finish(
        new Error(
          `${service.name} exited before it was ready (code=${service.process.exitCode}, signal=${service.process.signalCode}): ${ready.describe?.() ?? "probe pending"}\n${service.output()}`,
        ),
      );
    const failed = (cause: Error) => finish(new Error(`${service.name} failed to start`, { cause }));
    const timeout = setTimeout(
      () =>
        finish(
          new Error(
            `${service.name} was not ready after ${timeoutMs} ms: ${ready.describe?.() ?? "probe pending"}\n${service.output()}`,
          ),
        ),
      timeoutMs,
    );
    const check = async () => {
      if (settled) return;
      if (service.process.exitCode !== null || service.process.signalCode !== null) return exited();
      try {
        const isReady = await ready();
        if (settled) return;
        if (isReady) finish();
        else poll = setTimeout(() => void check(), 200);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    };
    service.process.once("exit", exited);
    service.process.once("error", failed);
    void check();
  });
}

/** Resolves once `ready` says so, or rejects naming `what` after `timeoutMs`: for what is not a process of the run. */
export async function waitFor(what: string, ready: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${what} was not ready after ${timeoutMs} ms`);
}

/** Whether a URL answers, optionally requiring the started process's bind record and response identity. */
export function answers(
  url: string,
  identity?: { service: Service; listening?: string; accepts: (response: Response) => Promise<boolean> },
) {
  let status = `${url}: not probed`;
  return Object.assign(
    async () => {
      if (identity?.listening && !identity.service.output().includes(identity.listening)) {
        status = `${url}: waiting for ${identity.listening}`;
        return false;
      }
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
        status = `${url}: HTTP ${response.status}`;
        if (identity) {
          const accepted = response.ok && (await identity.accepts(response));
          if (!response.bodyUsed) await response.body?.cancel();
          if (!accepted) status += "; service identity or health did not match";
          return accepted;
        }
        if (!response.bodyUsed) await response.body?.cancel();
        return true;
      } catch {
        status = `${url}: request or response failed`;
        return false;
      }
    },
    { describe: () => status },
  );
}

/** Readiness of the Connectors started by the stack. */
export function connectorsReady(service: Service, url: string) {
  return answers(`${url}/health`, {
    service,
    accepts: async (response) => {
      const body = await response.json();
      return body.status === "ok" && body.service === "connectors";
    },
  });
}

/** The API reports its actual bind, including when PORT=0; no other service's /health can supply this address. */
export function apiOrigin(service: Service): string | undefined {
  for (const line of service.output().split("\n")) {
    if (!line.startsWith("{")) continue;
    let entry: { msg?: string; port?: number };
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // the last output chunk may end halfway through a JSON line
    }
    if (entry.msg === "api listening" && Number.isInteger(entry.port) && (entry.port ?? 0) > 0)
      return `http://127.0.0.1:${entry.port}`;
  }
  return undefined;
}

/** The API's health format distinguishes it from the Core, vault and Connectors. */
export function apiReady(service: Service) {
  let status = "API: waiting for api listening";
  return Object.assign(
    async () => {
      const origin = apiOrigin(service);
      if (!origin) return false;
      const probe = answers(`${origin}/health`, {
        service,
        listening: '"api listening"',
        accepts: async (response) => {
          const body = await response.json();
          return body.status === "ok" && body.dependencies?.postgres === "up" && body.dependencies?.redis === "up";
        },
      });
      const ready = await probe();
      status = probe.describe();
      return ready;
    },
    { describe: () => status },
  );
}

/** Whether any process of the group `groupId` still exists. */
function groupAlive(groupId: number): boolean {
  try {
    process.kill(-groupId, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Sends `signal` to the service's process group and waits until no process of the group is left: a main process
 * that already exited may have left children behind. After 15 s the group gets SIGKILL; after 20 s this rejects.
 */
export async function stopService(service: Service, signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
  const groupId = service.process.pid;
  if (groupId === undefined || !groupAlive(groupId)) return;
  try {
    process.kill(-groupId, signal);
  } catch {
    return; // the group ended between the check and the signal
  }
  const started = Date.now();
  let killed = false;
  while (groupAlive(groupId)) {
    const waited = Date.now() - started;
    if (waited > 20_000) throw new Error(`${service.name}: process group ${groupId} still alive after SIGKILL`);
    if (waited > 15_000 && !killed) {
      killed = true;
      try {
        process.kill(-groupId, "SIGKILL");
      } catch {
        return; // the group ended between the check and the signal
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
