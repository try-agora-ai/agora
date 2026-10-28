import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import budget from "../apps/web/bundle-budget.json" with { type: "json" };

const kb = (bytes) => (bytes / 1000).toFixed(2);

export function checkBundle(out) {
  const manifest = JSON.parse(readFileSync(join(out, ".vite/manifest.json"), "utf8"));
  const chunks = new Map(
    Object.entries(manifest)
      .filter(([, chunk]) => chunk.file.endsWith(".js"))
      .map(([key, chunk]) => {
        const source = readFileSync(join(out, chunk.file));
        return [
          key,
          { ...chunk, source: source.toString("utf8"), bytes: source.length, gzip: gzipSync(source).length },
        ];
      }),
  );
  const problems = [];
  const lines = [];
  if (![...chunks.values()].some((chunk) => chunk.isEntry)) {
    problems.push("No JavaScript entry found in .vite/manifest.json");
  }
  for (const chunk of chunks.values()) {
    if (chunk.source.includes("Download the React DevTools")) {
      problems.push(`${chunk.file}: React development build detected (Download the React DevTools)`);
    }
    const line = `${chunk.file}: ${kb(chunk.bytes)} kB minified (limit ${kb(budget.chunkBytes)} kB)`;
    lines.push(line);
    if (chunk.bytes > budget.chunkBytes) problems.push(line);
    const compressed = `${chunk.file}: ${kb(chunk.gzip)} kB gzip (limit ${kb(budget.chunkGzipBytes)} kB)`;
    lines.push(compressed);
    if (chunk.gzip > budget.chunkGzipBytes) problems.push(compressed);
  }
  for (const [key, entry] of chunks) {
    if (!entry.isEntry) continue;
    const initial = new Set();
    const visit = (id) => {
      if (initial.has(id)) return;
      initial.add(id);
      for (const imported of chunks.get(id).imports ?? []) visit(imported);
    };
    visit(key);
    const files = [...initial].map((id) => chunks.get(id));
    const size = files.reduce((sum, chunk) => sum + chunk.gzip, 0);
    const line = `initial ${files.map((chunk) => chunk.file).join(" + ")}: ${kb(size)} kB gzip (limit ${kb(budget.initialGzipBytes)} kB)`;
    lines.push(line);
    if (size > budget.initialGzipBytes) problems.push(line);
  }
  return { lines, problems };
}

// With no argument, build fresh output rather than trusting a dist left by another command.
function main(dist) {
  const out = dist ?? execFileSync("/usr/bin/mktemp", ["-d", "-t", "bundle-check.XXXXXX"], { encoding: "utf8" }).trim();
  try {
    if (!dist) {
      const web = fileURLToPath(new URL("../apps/web/", import.meta.url));
      const build = spawnSync(
        process.execPath,
        [join(web, "node_modules/vite/bin/vite.js"), "build", "--outDir", out, "--emptyOutDir", "--manifest"],
        {
          cwd: web,
          env: { ...process.env, NODE_ENV: "production" },
          stdio: "inherit",
        },
      );
      if (build.status !== 0) return 1;
    }
    const result = checkBundle(out);
    for (const line of result.lines) console.log(`check:bundle: ${line}`);
    for (const problem of result.problems) console.error(`check:bundle: ${problem}`);
    if (result.problems.length > 0) {
      console.error(
        "check:bundle: Split code by route, move a heavy import to lazy loading, and inspect the chunk report above to find what grew.",
      );
    }
    console.log(`check:bundle: ${result.problems.length} problem(s)`);
    return result.problems.length === 0 ? 0 : 1;
  } finally {
    if (!dist) rmSync(out, { recursive: true, force: true });
  }
}

if (import.meta.main) process.exit(main(process.argv[2]));
