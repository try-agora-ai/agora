import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { text } from "node:stream/consumers";
import { type BrowserContext, test as base, type TestInfo } from "@playwright/test";
import { sharedStack } from "./config.ts";
import { assertRootReadLogs } from "./connections.ts";
import { attachRootReadFailure, observeRootReads } from "./root-diagnostics.ts";

type DiagnosticWindow = { contexts: Set<BrowserContext>; apiOffset: number; connectorsOffset: number };
const windows = new WeakMap<TestInfo, DiagnosticWindow>();
const readLog = (file: string, offset: number) => text(createReadStream(file, { start: offset }));

/** Checks server failures while Playwright still attributes assertions and attachments to this test. */
export const test = base.extend<{ rootReadDiagnostics: undefined }>({
  rootReadDiagnostics: [
    async ({ browserName: _browserName }, use, info) => {
      const { apiLogFile, connectorsLogFile } = sharedStack();
      const [api, connectors] = await Promise.all([stat(apiLogFile), stat(connectorsLogFile)]);
      const window = { contexts: new Set<BrowserContext>(), apiOffset: api.size, connectorsOffset: connectors.size };
      windows.set(info, window);
      try {
        await use(undefined);
        try {
          assertRootReadLogs(await readLog(apiLogFile, window.apiOffset));
        } catch (error) {
          for (const context of window.contexts) await attachRootReadFailure(context);
          throw error;
        }
      } finally {
        windows.delete(info);
      }
    },
    { auto: true },
  ],
});

/** Installed before navigation, so an OAuth return cannot outrun observation of its first roots response. */
export async function watchSourceRoots(context: BrowserContext) {
  const info = test.info();
  const window = windows.get(info);
  if (!window) throw new Error("Source roots must be observed inside the diagnostic test fixture");
  window.contexts.add(context);
  const { apiLogFile, connectorsLogFile } = sharedStack();
  observeRootReads(context, async (observer) => {
    const [api, connectors] = await Promise.all([
      readLog(apiLogFile, window.apiOffset),
      readLog(connectorsLogFile, window.connectorsOffset),
    ]);
    await info.attach("source-root-diagnostics", {
      body: Buffer.from(JSON.stringify(await observer.report(api, connectors), null, 2)),
      contentType: "application/json",
    });
  });
}
