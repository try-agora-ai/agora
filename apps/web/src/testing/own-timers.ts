import { AsyncLocalStorage } from "node:async_hooks";
import { onTestFinished, vi } from "vitest";

type Arm = (handler: () => void, delay?: number) => ReturnType<typeof setTimeout>;
type Disarm = (id: ReturnType<typeof setTimeout> | undefined) => void;

/**
 * #964, #980: the timers scheduled by the work started in `run`, followed through its own async chain. Use it instead
 * of `vi.getTimerCount()`, which counts every timer of the process: the worker keeps one process for many test files
 * (#819, `isolate: false`), and a timer that work left by another file schedules while this test runs would be counted
 * as the code's. Call it after `vi.useFakeTimers()`; it puts the clock's own functions back when the test finishes.
 */
export function ownTimers() {
  if (!vi.isFakeTimers()) throw new Error("ownTimers: call vi.useFakeTimers() first");
  const scope = new AsyncLocalStorage<true>();
  const saved = { setTimeout, clearTimeout, setInterval, clearInterval };
  const pending = new Set<ReturnType<typeof setTimeout>>();
  const scheduled: Array<number | undefined> = [];
  const own =
    (arm: Arm, once: boolean): Arm =>
    (handler, delay) => {
      if (!scope.getStore()) return arm(handler, delay);
      scheduled.push(delay);
      const id = arm(() => {
        if (once) pending.delete(id);
        handler();
      }, delay);
      pending.add(id);
      return id;
    };
  const disarm =
    (clear: Disarm): Disarm =>
    (id) => {
      if (id !== undefined) pending.delete(id);
      clear(id);
    };
  const wrapped = {
    setTimeout: own(saved.setTimeout, true),
    setInterval: own(saved.setInterval, false),
    clearTimeout: disarm(saved.clearTimeout),
    clearInterval: disarm(saved.clearInterval),
  };
  Object.assign(globalThis, wrapped);
  // `vi.useRealTimers()` in an afterEach puts the real functions back first; those stay.
  onTestFinished(() => {
    for (const name of ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] as const) {
      if (globalThis[name] === wrapped[name]) Object.assign(globalThis, { [name]: saved[name] });
    }
  });
  return {
    /** Runs `work`; every timer it schedules, now or after any await, is counted. */
    run: <T>(work: () => T): T => scope.run(true, work),
    /** The delay of each timer the work scheduled, in order. */
    scheduled: () => [...scheduled],
    /** How many of them are still armed: not fired, for a timeout, and not cleared. */
    pending: () => pending.size,
  };
}
