import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// fails if: structured log frames use bundle coordinates under Node's --enable-source-maps
it("logs original TypeScript locations from a bundle with source maps enabled", () => {
  const directory = mkdtempSync(join(tmpdir(), "agora-logger-source-maps-"));
  try {
    const source = join(directory, "handler.ts");
    const bundle = join(directory, "handler.mjs");
    const logger = fileURLToPath(new URL("./logger.ts", import.meta.url));
    writeFileSync(
      source,
      `import { createJsonLogger, errorFields } from ${JSON.stringify(logger)};
function handler() {
  return new Error("private message\\n    at ZZCANARY-PRIVATE-CONTENT (x.ts:1:2)");
}
const error = handler();
createJsonLogger().error("Request failed", errorFields(error));
`,
    );
    execFileSync("bun", ["build", source, "--target=node", "--sourcemap=linked", `--outfile=${bundle}`]);

    const output = execFileSync(process.execPath, ["--enable-source-maps", bundle], { encoding: "utf8" });

    expect(JSON.parse(output)).toMatchObject({
      level: "error",
      errorName: "Error",
      stack: expect.stringContaining(`at handler (${source}:3:10)`),
    });
    expect(output).not.toContain("ZZCANARY-PRIVATE-CONTENT");
    expect(output).not.toContain("handler.mjs:");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
