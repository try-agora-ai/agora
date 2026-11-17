import { record } from "./common.mjs";

/** Owns resources before startup can be interrupted; an in-flight acquisition settles before disposal. */
export function resources(output) {
  const controller = new AbortController();
  const disposers = [];
  const acquisitions = new Set();
  let closing = false;
  const handlers = new Map();
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ]) {
    const handler = () => {
      process.exitCode = code;
      controller.abort(new Error(`Interrupted by ${signal}`));
    };
    handlers.set(signal, handler);
    process.on(signal, handler);
  }
  record(`${output}/resources.jsonl`, { harnessPid: process.pid });
  const check = () => {
    controller.signal.throwIfAborted();
    if (closing) throw new Error("Resources are closing");
  };
  const own = (dispose, manifest = {}) => {
    disposers.push(dispose);
    record(`${output}/resources.jsonl`, manifest);
  };
  return {
    check,
    own,
    async acquire(open, close, manifest = () => ({})) {
      check();
      // Never abandon acquisition on abort: a late result still needs its disposer registered.
      const pending = (async () => {
        const value = await open();
        own(() => close(value), manifest(value));
        check();
        return value;
      })();
      acquisitions.add(pending);
      try {
        return await pending;
      } finally {
        acquisitions.delete(pending);
      }
    },
    async wait(promise) {
      // Observe the promise before check() can throw: an interrupted caller abandons it (a readiness probe of a
      // service already started), and its later rejection, when close() stops that service, must not crash cleanup
      // before the database is dropped (#859). The caller still gets the rejection through the race below.
      Promise.resolve(promise).catch(() => {});
      check();
      let abort;
      try {
        return await Promise.race([
          promise,
          new Promise((_, reject) => {
            abort = () => reject(controller.signal.reason);
            controller.signal.addEventListener("abort", abort, { once: true });
          }),
        ]);
      } finally {
        controller.signal.removeEventListener("abort", abort);
      }
    },
    async close() {
      closing = true;
      // A timed scenario may be interrupted while opening its next proxy. Wait for its ownership to be recorded.
      await Promise.allSettled([...acquisitions]);
      const failures = [];
      for (const dispose of disposers.reverse()) {
        try {
          await dispose();
        } catch (error) {
          failures.push(error);
        }
      }
      for (const [signal, handler] of handlers) process.off(signal, handler);
      if (failures.length) throw new AggregateError(failures, "Resource cleanup failed");
    },
  };
}
