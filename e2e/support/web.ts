import { repoRoot, startService } from "./processes.ts";

/** Builds the web into `outDir` for the end-to-end run. */
export async function buildWeb(outDir: string): Promise<void> {
  const vite = `${repoRoot}apps/web/node_modules/vite/bin/vite.js`;
  // A development build: only it offers the direct sign-in of DEV_SIGN_IN (ADR-0027) that every spec starts with. It
  // is asked for here, since the root .env's NODE_ENV no longer reaches `vite build` (#455).
  const build = startService("web build", "apps/web/", [vite, "build", "--outDir", outDir, "--emptyOutDir"], {
    NODE_ENV: "development",
  });
  const code = await new Promise<number | null>((resolve) => build.process.once("exit", resolve));
  if (code !== 0) throw new Error(`web build failed:\n${build.output()}`);
}
