// Checks what each package.json declares:
//
// - the boundaries between packages (skill `arquitetura`, "Quem pode importar quem"): Biome blocks the
//   import, this blocks the dependency;
// - versions live in one place: every dependency of a workspace package points to the pnpm catalog
//   (`catalog:`) or to another package of the repository (`workspace:*`), and the catalog has no unused entry.
//
// `experiments/` is investigation code with its own lockfile and is not part of the workspace (ADR-0015).
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

export const BOUNDARIES = {
  "packages/contracts": {
    dependencies: { only: [/^zod$/] },
  },
  "packages/domain": {
    dependencies: { never: [/^hono$/, /^@hono\//, /^@temporalio\//, /^@agora\/(api|web)$/] },
  },
  "apps/api": {
    dependencies: { never: [/^drizzle-orm$/, /^pg$/, /^@redis\//, /^redis$/, /^@agora\/web$/] },
  },
  "apps/web": {
    // The API client type is type-only: it belongs in devDependencies.
    dependencies: { never: [/^@agora\/(domain|api)$/, /^drizzle-orm$/, /^pg$/, /^@redis\//] },
    devDependencies: { never: [/^@agora\/domain$/] },
  },
};

/** @param {Record<string, object>} manifests package.json contents by directory (`"."` is the root) */
export function findBoundaryProblems(manifests, boundaries = BOUNDARIES) {
  const problems = [];
  for (const [dir, fields] of Object.entries(boundaries)) {
    for (const [field, rule] of Object.entries(fields)) {
      for (const name of Object.keys(manifests[dir]?.[field] ?? {})) {
        const forbidden = rule.never?.some((pattern) => pattern.test(name));
        const unlisted = rule.only && !rule.only.some((pattern) => pattern.test(name));
        if (forbidden || unlisted) {
          problems.push(
            `${dir}/package.json: "${name}" is not allowed in ${field}. Remove it and reach that code through ` +
              "the package that owns it.",
          );
        }
      }
    }
  }
  return problems;
}

/** Reads the `catalog:` block of pnpm-workspace.yaml: one `name: version` per line, two spaces in. */
export function parseCatalog(yaml) {
  const catalog = {};
  let inside = false;
  for (const line of yaml.split("\n")) {
    if (/^catalog:\s*$/.test(line)) {
      inside = true;
      continue;
    }
    if (!inside || line.trim() === "" || line.trim().startsWith("#")) continue;
    const entry = /^ {2}(?:"([^"]+)"|'([^']+)'|([^\s:"']+)):\s*["']?([^"'\s#]+)["']?\s*(?:#.*)?$/.exec(line);
    if (!entry) {
      if (/^\S/.test(line)) inside = false;
      continue;
    }
    catalog[entry[1] ?? entry[2] ?? entry[3]] = entry[4];
  }
  return catalog;
}

/**
 * @param {Record<string, object>} manifests package.json contents by directory (`"."` is the root)
 * @param {Record<string, string>} catalog
 */
export function findCatalogProblems(manifests, catalog) {
  const problems = [];
  const used = new Set();
  for (const [dir, manifest] of Object.entries(manifests)) {
    const file = dir === "." ? "package.json" : `${dir}/package.json`;
    for (const field of FIELDS) {
      for (const [name, spec] of Object.entries(manifest[field] ?? {})) {
        if (String(spec).startsWith("workspace:")) continue;
        if (spec !== "catalog:") {
          problems.push(
            `${file}: "${name}" in ${field} declares "${spec}". Declare the version once, under "catalog:" in ` +
              'pnpm-workspace.yaml, and write "catalog:" here.',
          );
          continue;
        }
        used.add(name);
        if (!(name in catalog)) {
          problems.push(
            `${file}: "${name}" points to the catalog, but pnpm-workspace.yaml has no entry for it. Add ` +
              `"${name}: <version>" under "catalog:".`,
          );
        }
      }
    }
  }
  for (const name of Object.keys(catalog)) {
    if (!used.has(name)) {
      problems.push(`pnpm-workspace.yaml: catalog entry "${name}" is not used by any package.json. Remove it.`);
    }
  }
  return problems;
}

function main() {
  const root = new URL("../", import.meta.url);
  const readJson = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
  const manifests = { ".": readJson("package.json") };
  for (const group of ["apps", "packages"]) {
    for (const entry of readdirSync(new URL(`${group}/`, root), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        manifests[`${group}/${entry.name}`] = readJson(`${group}/${entry.name}/package.json`);
      } catch (error) {
        // Reserved folders (apps/run-worker, apps/connectors) have no package.json yet.
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
  const catalog = parseCatalog(readFileSync(new URL("pnpm-workspace.yaml", root), "utf8"));

  const problems = [...findBoundaryProblems(manifests), ...findCatalogProblems(manifests, catalog)];
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error('\nSee .agents/skills/arquitetura/SKILL.md, section "Quem pode importar quem", and ADR-0015.');
    return 1;
  }
  console.log(
    `check:deps: ${Object.keys(manifests).length} package.json inside the boundaries, all versions in the catalog`,
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
