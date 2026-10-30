import fs, { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { SubscriptionCredentials } from "./subscription-credentials.ts";

const paths: string[] = [];
const seed = { type: "oauth" as const, access: "access-canary", refresh: "seed-canary", expires: 4102444800000 };
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});
async function storage() {
  const root = await mkdtemp(join(tmpdir(), "agora-oauth-"));
  paths.push(root);
  return join(root, "nested", "credentials");
}

// fails if: a rotated pair is discarded when the durable filesystem refuses the write
it("keeps a rotated pair in memory after a persistence failure", async () => {
  const directory = await storage();
  await mkdir(directory, { recursive: true });
  await mkdir(join(directory, "openai-codex.json.tmp"));
  const outcomes: unknown[] = [];
  const store = new SubscriptionCredentials({
    directory,
    workspaceIds: [],
    codex: JSON.stringify(seed),
    onRefresh: (...args) => outcomes.push(args),
  });
  const next = { ...seed, access: "rotated-access-canary", refresh: "rotated-refresh-canary" };
  await expect(store.modify("openai-codex", async () => next)).resolves.toEqual(next);
  expect(await store.read("openai-codex")).toEqual(next);
  expect(outcomes).toEqual([["openai-codex", "error"]]);
});

// fails if: disk corruption silently restores an obsolete environment seed or invalid tokens are accepted
it.each([
  "not-json",
  "null",
  '{"type":"api_key"}',
  ...["access", "refresh", "expires"].map((field) => JSON.stringify({ ...seed, [field]: null })),
  JSON.stringify({ ...seed, access: "" }),
  JSON.stringify({ ...seed, refresh: "" }),
  ...["access", "refresh"].map((field) => JSON.stringify({ ...seed, [field]: 1 })),
  JSON.stringify({ ...seed, type: "api_key" }),
])("refuses corrupt saved credentials: %s", async (invalid) => {
  const directory = await storage();
  const store = new SubscriptionCredentials({ directory, workspaceIds: [], anthropic: JSON.stringify(seed) });
  await store.modify("anthropic", async () => seed);
  expect((await stat(directory)).mode & 0o777).toBe(0o700);
  await writeFile(join(directory, "anthropic.json"), invalid);
  const restarted = new SubscriptionCredentials({ directory, workspaceIds: [], anthropic: JSON.stringify(seed) });
  await expect(restarted.read("anthropic")).rejects.toMatchObject({
    message: "The subscription credential is unavailable",
    retryable: false,
  });
  expect(await readFile(join(directory, "anthropic.json"), "utf8")).toBe(invalid);
});

// fails if: the store loses successful writes, skips fsync, refreshes unnecessarily or masks storage/refresh errors
it("persists private tokens with fsync and refuses unreadable storage", async () => {
  const directory = await storage();
  const outcomes: unknown[] = [];
  const store = new SubscriptionCredentials({
    directory,
    workspaceIds: [],
    codex: JSON.stringify(seed),
    onRefresh: (...args) => outcomes.push(args),
  });
  const writes = vi.spyOn(fs, "writeFile");
  await store.modify("openai-codex", async () => seed);
  expect(writes).toHaveBeenCalledWith(join(directory, "openai-codex.json.tmp"), JSON.stringify(seed), {
    mode: 0o600,
    flush: true,
  });
  expect((await stat(join(directory, "openai-codex.json"))).mode & 0o777).toBe(0o600);
  expect(await store.modify("openai-codex", async () => undefined)).toEqual(seed);
  expect(writes).toHaveBeenCalledTimes(1);
  expect(await store.read("unknown")).toBeUndefined();
  expect(await store.read("anthropic")).toBeUndefined();
  const restarted = new SubscriptionCredentials({ directory, workspaceIds: [], codex: JSON.stringify(seed) });
  expect(await restarted.read("openai-codex")).toEqual(seed);
  await expect(
    restarted.modify("openai-codex", async () => {
      throw new Error("refresh-canary");
    }),
  ).rejects.toMatchObject({ message: "The subscription credential could not be renewed", retryable: false });
  expect(outcomes).toEqual([["openai-codex", "ok"]]);
  await writeFile(join(directory, "blocked"), "file");
  const blocked = new SubscriptionCredentials({
    directory: join(directory, "blocked"),
    workspaceIds: [],
    codex: JSON.stringify(seed),
  });
  await expect(blocked.read("openai-codex")).rejects.toMatchObject({
    message: "The subscription credential is unavailable",
    retryable: false,
  });
});
