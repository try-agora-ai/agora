// Empacota a API e o comando de migrations em arquivos únicos para a imagem de contêiner.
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
  // Dependências em CommonJS (pg) usam require() para os módulos do Node.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);',
  },
  logLevel: "info",
});
