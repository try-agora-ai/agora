import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { closeTestResources, makeTestDeps } from "./deps.ts";
import { startAndWait } from "./locks.ts";
import { testWorker } from "./worker.ts";

// fails if: a query the test's dependencies still run once the test ends goes on into the next test's cleanup, where
// it deadlocks with the TRUNCATE (#175), or a query they start after the test ends still reaches the database
it("closing a test's resources waits for the queries its dependencies still run, and refuses new ones", async () => {
  const deps = makeTestDeps();
  const holder = await testWorker().db.$client.connect();
  const order: string[] = [];
  try {
    await holder.query("begin");
    await holder.query("lock table room in access exclusive mode");
    const { pending } = await startAndWait(1, () => deps.db.execute(sql`select count(*) from room`));
    const query = pending.then(() => order.push("query"));
    const closing = closeTestResources().then(() => order.push("closed"));
    await holder.query("commit");
    await Promise.all([query, closing]);
  } finally {
    holder.release();
  }

  expect(order).toEqual(["query", "closed"]);
  // Drizzle wraps the pool's refusal.
  await expect(deps.db.execute(sql`select 1`)).rejects.toMatchObject({
    cause: { message: "Cannot use a pool after calling end on the pool" },
  });
});

// fails if: the cleanup takes a pool that is still ending, as the API shutdown leaves it while a query runs, for one
// already ended, and the next test's TRUNCATE starts with that query still in flight
it("closing a test's resources waits for a pool the test started ending to finish", async () => {
  const deps = makeTestDeps();
  const holder = await testWorker().db.$client.connect();
  const order: string[] = [];
  try {
    await holder.query("begin");
    await holder.query("lock table room in access exclusive mode");
    const { pending } = await startAndWait(1, () => deps.db.execute(sql`select count(*) from room`));
    const query = pending.then(() => order.push("query"));
    const ending = deps.db.$client.end();
    const closing = closeTestResources().then(() => order.push("closed"));
    await holder.query("commit");
    await Promise.all([query, ending, closing]);
  } finally {
    holder.release();
  }

  expect(order).toEqual(["query", "closed"]);
});

// fails if: a test that ends its dependencies' pool itself, as the API shutdown does, makes the cleanup reject with a
// second end() and needs a database of its own to avoid it
it("closing a test's resources accepts a pool the test already ended", async () => {
  const deps = makeTestDeps();
  await deps.db.$client.end();

  await expect(closeTestResources()).resolves.toBeUndefined();
});

// fails if: closing in the order of opening brings back the first fake instead of the real fetch, and every later test
// in the worker gets "unscripted call" from a provider nobody installed (#819)
it("a test with two sets of dependencies leaves the real fetch behind", async () => {
  const real = globalThis.fetch;
  makeTestDeps();
  makeTestDeps();
  expect(globalThis.fetch).not.toBe(real);

  await closeTestResources();

  expect(globalThis.fetch).toBe(real);
});
