// Bundles the API and the migrations command into single files for the container image.
import { build } from "esbuild";

await build({
  entryPoints: ["src/main.ts", "src/migrate.ts"],
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  sourcemap: true,
  external: ["pg-native"],
  // CommonJS dependencies (pg) call require() for Node modules, which an ESM bundle does not define.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);',
  },
  logLevel: "info",
});
