import { createServer } from "node:net";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { loadTestEnv } from "../tests/config.ts";
import { type Service, startService } from "./support/processes.ts";
import { startStack } from "./support/stack.ts";

// fails if: a vault answering on the API's port makes startup pass, or failed startup leaves its services/databases
test("an API forced onto the vault's port fails startup and cleans up the whole stack", async () => {
  let unexpectedStop: (() => Promise<void>) | undefined;
  let api: Service | undefined;
  let env: Record<string, string> | undefined;
  try {
    await expect(async () => {
      unexpectedStop = await startStack(async (apiEnv: Record<string, string>) => {
        env = apiEnv;
        expect(apiEnv.PORT).toBe("0");
        const intruder = createServer();
        try {
          await expect(
            new Promise<void>((resolve, reject) => {
              intruder.once("error", reject);
              intruder.listen(Number(new URL(apiEnv.BETTER_AUTH_URL ?? "").port), "127.0.0.1", resolve);
            }),
          ).rejects.toMatchObject({ code: "EADDRINUSE" });
        } finally {
          await new Promise<void>((resolve) => intruder.close(() => resolve()));
        }
        api = startService("api", "apps/api/", ["src/main.ts"], {
          ...apiEnv,
          PORT: new URL(apiEnv.CREDENTIALS_URL ?? "").port,
        });
        return api;
      });
    }).rejects.toThrow(/api exited before it was ready.*code=1/s);
    expect(api?.output()).toContain("EADDRINUSE");
    expect(api?.process.exitCode).toBe(1);
    expect(env).toBeDefined();
    if (!env) throw new Error("The API launcher was not called");

    for (const key of ["CORE_URL", "CREDENTIALS_URL", "CONNECTORS_URL", "BETTER_AUTH_URL"]) {
      const listener = createServer();
      try {
        await expect(
          new Promise<void>((resolve, reject) => {
            listener.once("error", reject);
            listener.listen(Number(new URL(env?.[key] ?? "").port), "127.0.0.1", resolve);
          }),
        ).resolves.toBeUndefined();
      } finally {
        await new Promise<void>((resolve) => listener.close(() => resolve()));
      }
    }

    const database = new URL(env.API_DATABASE_URL ?? "").pathname.slice(1);
    const admin = new pg.Client({ connectionString: loadTestEnv().adminUrl });
    await admin.connect();
    try {
      const result = await admin.query("SELECT datname FROM pg_database WHERE datname = ANY($1::text[])", [
        [database, `${database}_core`, `${database}_credentials`, `${database}_connectors`],
      ]);
      expect(result.rows).toEqual([]);
    } finally {
      await admin.end();
    }
  } finally {
    await unexpectedStop?.();
  }
});
