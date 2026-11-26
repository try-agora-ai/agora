import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { applyMigrations, closeDb, createDb } from "@agora/domain";
import { createScratchDatabase, makeTestDeps, ownerOfNewWorkspace } from "@agora/domain/testing";
import { expect, inject, it } from "vitest";
import { z } from "zod";

// Provided by tests/global-setup.ts, which this package's type check does not include.
declare module "vitest" {
  export interface ProvidedContext {
    redisUrl: string;
  }
}

const API_DIR = fileURLToPath(new URL("..", import.meta.url));
const Scripts = z.object({ scripts: z.record(z.string(), z.string()) });

// #1386: a command exits within 0.4 s of its first output, even with all of them started at once on 4 CPUs; one that
// keeps a connection open never exits by itself. The deadline starts at that output, not at the spawn.
const EXIT_DEADLINE_MS = 10_000;
// #1386: until it prints, a command is loading @agora/domain (about 3,100 modules, 2 s of CPU). Eleven at once on the
// CI's 4 vCPUs, beside the other test workers, took 10 to 12 s: the start has its own bound, apart from the exit.
const START_DEADLINE_MS = 25_000;
// The database is migrated, every process starts in parallel, then each has its exit deadline.
const TEST_TIMEOUT_MS = 40_000;

/** Each `ops:*` script of the root package and the file the API package runs for it, as the operator calls it. */
function operatorCommands(): Map<string, string> {
  const root = Scripts.parse(JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")));
  const api = Scripts.parse(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")));
  const commands = new Map<string, string>();
  for (const [name, script] of Object.entries(root.scripts)) {
    if (!name.startsWith("ops:")) continue;
    const apiScript = /^bun run --cwd apps\/api (\S+)$/.exec(script)?.[1];
    const file = apiScript && /\s(src\/\S+\.ts)$/.exec(api.scripts[apiScript] ?? "")?.[1];
    if (!file) throw new Error(`${name} does not run a file of the API package: ${script}`);
    commands.set(name, file);
  }
  return commands;
}

/**
 * Runs `file` with only the variables of `env`; `null` when it has not printed by the start deadline, or is still
 * running at the exit deadline after its first output, then killed.
 */
async function exitCodeWithin(file: string, args: string[], env: Record<string, string>): Promise<number | null> {
  const child = spawn(process.execPath, [file, ...args], { cwd: API_DIR, env, stdio: ["ignore", "pipe", "pipe"] });
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<"running">((resolve) => {
    timer = setTimeout(() => resolve("running"), START_DEADLINE_MS);
    let hasPrinted = false;
    const printed = () => {
      if (hasPrinted) return;
      hasPrinted = true;
      clearTimeout(timer);
      timer = setTimeout(() => resolve("running"), EXIT_DEADLINE_MS);
    };
    child.stdout.once("data", printed);
    child.stderr.once("data", printed);
  });
  // Read and dropped, so a full pipe never holds a command back.
  child.stdout.resume();
  child.stderr.resume();
  const outcome = await Promise.race([exited, deadline]);
  clearTimeout(timer);
  if (outcome !== "running") return outcome;
  child.kill("SIGKILL");
  await exited;
  return null;
}

// fails if: an operator command keeps a connection open after printing, so it waits for Ctrl+C and a script that
// calls it hangs, or it ends with the wrong exit code (#1356)
it(
  "every ops command exits by itself after printing, with 0 when it did its work and 1 when it was misused",
  async () => {
    const databaseUrl = await createScratchDatabase();
    await applyMigrations({ databaseUrl });
    const db = createDb({ url: databaseUrl });
    let workspace: string;
    try {
      const owner = await ownerOfNewWorkspace(makeTestDeps({ db }), {
        subject: "google-ada",
        email: "ada@acme.test",
        name: "Ada",
      });
      workspace = `workspace_${owner.auth.workspaceId}`;
    } finally {
      await closeDb(db);
    }
    const env = {
      API_DATABASE_URL: databaseUrl,
      REDIS_URL: inject("redisUrl"),
      NODE_ENV: "development",
      DEV_SIGN_IN: "true",
      BETTER_AUTH_SECRET: "a-secret-of-at-least-thirty-two-characters",
      BETTER_AUTH_URL: "http://127.0.0.1/api/auth",
      GOOGLE_CLIENT_ID: "unused",
      GOOGLE_CLIENT_SECRET: "unused",
      MICROSOFT_CLIENT_ID: "unused",
      MICROSOFT_CLIENT_SECRET: "unused",
    };
    // Only `ops:payments` reads it alone; the API's configuration takes the payments' variables all together or none.
    // Never called: the misuse is refused before any request to Stripe.
    const envOf = (name: string) => (name === "ops:payments" ? { ...env, STRIPE_SECRET_KEY: "sk_test_unused" } : env);
    // The work each command does with the database; `ops:payments` works only against Stripe, so only its misuse runs.
    const work: Record<string, string[] | undefined> = {
      "ops:feature": ["list", workspace],
      "ops:credits": ["list", workspace],
      "ops:usage": [workspace],
      "ops:plan": ["show", workspace],
      "ops:top-up": ["show", workspace],
      "ops:payments": undefined,
    };
    const commands = operatorCommands();
    expect([...commands.keys()].sort()).toEqual(Object.keys(work).sort());

    const runs = [...commands].flatMap(([name, file]) => {
      const args = work[name];
      return [
        ...(args ? [exitCodeWithin(file, args, envOf(name)).then((code) => [name, code] as const)] : []),
        exitCodeWithin(file, [], envOf(name)).then((code) => [`${name} (no command)`, code] as const),
      ];
    });

    expect(Object.fromEntries(await Promise.all(runs))).toEqual({
      "ops:feature": 0,
      "ops:feature (no command)": 1,
      "ops:credits": 0,
      "ops:credits (no command)": 1,
      "ops:usage": 0,
      "ops:usage (no command)": 1,
      "ops:plan": 0,
      "ops:plan (no command)": 1,
      "ops:top-up": 0,
      "ops:top-up (no command)": 1,
      "ops:payments (no command)": 1,
    });
  },
  TEST_TIMEOUT_MS,
);
