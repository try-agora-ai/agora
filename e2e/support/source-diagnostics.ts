import { readFile } from "node:fs/promises";
import { type BrowserContext, test } from "@playwright/test";
import { sharedStack } from "./config.ts";
import { observeRootReads } from "./root-diagnostics.ts";

/** Installed before navigation, so an OAuth return cannot outrun observation of its first roots response. */
export async function watchSourceRoots(context: BrowserContext) {
  const info = test.info();
  const { apiLogFile, connectorsLogFile } = sharedStack();
  const apiOffset = (await readFile(apiLogFile, "utf8")).length;
  const connectorsOffset = (await readFile(connectorsLogFile, "utf8")).length;
  observeRootReads(context, async (observer) => {
    const [api, connectors] = await Promise.all([readFile(apiLogFile, "utf8"), readFile(connectorsLogFile, "utf8")]);
    await info.attach("source-root-diagnostics", {
      body: Buffer.from(
        JSON.stringify(await observer.report(api.slice(apiOffset), connectors.slice(connectorsOffset)), null, 2),
      ),
      contentType: "application/json",
    });
  });
}
