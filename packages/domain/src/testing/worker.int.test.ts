import { expect, it } from "vitest";
import { probeRedis } from "./redis-probe.ts";
import { closeTestWorker, initTestWorker, resetTestWorker, testWorker } from "./worker.ts";

// fails if: the cleanup client bypasses the Valkey-compatible handshake used in production
it("resetting a test worker sends no unsupported handshake commands", async () => {
  const context = testWorker();
  const probe = await probeRedis(context.redisUrl);
  await closeTestWorker();
  initTestWorker({ ...context, redisUrl: probe.url });
  try {
    await resetTestWorker();

    // Redis 7.0 in a declared cloud fallback refuses only the two CLIENT SETINFO announcements.
    expect(probe.errors().length, probe.errors().join("; ")).toBe(context.redisIsCloudFallback ? 2 : 0);
  } finally {
    await closeTestWorker();
    initTestWorker(context);
    await probe.close();
  }
});
