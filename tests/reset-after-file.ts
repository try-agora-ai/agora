import { vi } from "vitest";
import { snapshotEnv } from "./config.ts";

// Evaluated once per worker: with `isolate: false` Vitest runs the setup file again for each test file, but keeps this
// module, so these are the values from before any test file ran. Vitest's own bookkeeping stays out of both.
const isVitestOwn = (name: string): boolean => name.startsWith("VITEST") || name.startsWith("__");

const restoreEnv = snapshotEnv(isVitestOwn);
const pristineGlobals = new Map(
  Object.getOwnPropertyNames(globalThis)
    .filter((name) => !isVitestOwn(name))
    .map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
);

/**
 * #819: what a test file changed in the process and the next file in the same worker would inherit: the stubs,
 * the fake clock, the environment variables and the global values (a `fetch` left replaced).
 */
export function resetAfterFile(): void {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  restoreEnv();
  for (const name of Object.getOwnPropertyNames(globalThis)) {
    if (isVitestOwn(name)) continue;
    const pristine = pristineGlobals.get(name);
    if (pristine === undefined) Reflect.deleteProperty(globalThis, name);
    else if (Object.getOwnPropertyDescriptor(globalThis, name)?.value !== pristine.value) {
      Object.defineProperty(globalThis, name, pristine);
    }
  }
}
