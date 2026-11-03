import { spawnSync } from "node:child_process";

const LIMITS = { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 };

/** Runs a read-only helper; a failure to start comes back as a non-zero status, never as an exception. */
export function run(program, args, cwd, timeout) {
  const result = spawnSync(program, args, { ...LIMITS, cwd, timeout, stdio: ["ignore", "pipe", "pipe"] });
  return { status: result.status ?? 1, stdout: result.stdout ?? "" };
}

export const git = (args, cwd) => run("git", args, cwd, 15_000);
export const gh = (args, cwd) => run("gh", args, cwd, 20_000);
