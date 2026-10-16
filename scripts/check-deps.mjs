// Checks what each package.json declares:
//
// - the boundaries between packages (skill `arquitetura`, "Quem pode importar quem"): Biome blocks the
//   import, this blocks the dependency;
// - versions live in one place: every dependency of a workspace package points to the catalog of the root
//   package.json (`workspaces.catalog`, written `catalog:`) or to another package of the repository
//   (`workspace:*`), and the catalog has no unused entry. Bun has no strict catalog mode, so this is the only
//   thing that refuses a version written straight into a package.json (ADR-0019);
// - no dependency may run an install script: `trustedDependencies` stays an empty list (ADR-0019).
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
    // ADR-0034: of Temporal, only the client, for the adapter that launches runs; the worker is apps/run-worker.
    // ADR-0033: and the client's OpenTelemetry interceptor, which carries the trace into the workflow.
    dependencies: {
      never: [
        /^hono$/,
        /^@hono\//,
        /^@temporalio\/(?!(client|interceptors-opentelemetry-v2)$)/,
        /^@agora\/(api|web)$/,
        /^@opentelemetry\//,
      ],
    },
  },
  // ADR-0033: the only package that imports OpenTelemetry, and it imports nothing else.
  "packages/telemetry": {
    dependencies: { only: [/^@opentelemetry\//] },
  },
  "apps/api": {
    // ADR-0020: Better Auth is a dependency of packages/domain only, where its adapter lives. So are pi and the
    // Temporal client (#18).
    dependencies: {
      never: [
        /^drizzle-orm$/,
        /^pg$/,
        /^@redis\//,
        /^redis$/,
        /^@agora\/web$/,
        /^better-auth$/,
        /^@better-auth\//,
        /^@earendil-works\//,
        /^@temporalio\//,
        /^@opentelemetry\//,
      ],
    },
  },
  "apps/run-worker": {
    // The transport shell of Temporal (#18): data, the login and the models come through @agora/domain.
    dependencies: {
      never: [
        /^drizzle-orm$/,
        /^pg$/,
        /^@redis\//,
        /^redis$/,
        /^hono$/,
        /^@hono\//,
        /^@agora\/(api|web)$/,
        /^better-auth$/,
        /^@better-auth\//,
        /^@earendil-works\//,
        /^@opentelemetry\//,
      ],
    },
  },
  "apps/web": {
    // The API client type is type-only: it belongs in devDependencies.
    dependencies: {
      never: [
        /^@agora\/(domain|api|telemetry)$/,
        /^drizzle-orm$/,
        /^pg$/,
        /^@redis\//,
        /^better-auth$/,
        /^@better-auth\//,
        /^@opentelemetry\//,
      ],
    },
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

/** The version catalog: `workspaces.catalog` of the root package.json, empty when there is none. */
export function readCatalog(rootManifest) {
  return rootManifest?.workspaces?.catalog ?? {};
}

/**
 * Without the field, Bun runs the install scripts of the packages on its default trust list (esbuild among
 * them); with a name in it, it runs that package's scripts. Either way, code from the registry runs on install.
 */
export function findTrustProblems(rootManifest) {
  const trusted = rootManifest?.trustedDependencies;
  if (Array.isArray(trusted) && trusted.length === 0) return [];
  return [
    `package.json: "trustedDependencies" must be an empty list, and it is ${JSON.stringify(trusted)}. With it missing ` +
      "or with a name in it, Bun runs install scripts of dependencies. A package that needs one is a decision for " +
      "an ADR (ADR-0019).",
  ];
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
            `${file}: "${name}" in ${field} declares "${spec}". Declare the version once, under ` +
              '"workspaces.catalog" in the root package.json, and write "catalog:" here.',
          );
          continue;
        }
        used.add(name);
        if (!(name in catalog)) {
          problems.push(
            `${file}: "${name}" points to the catalog, but the root package.json has no entry for it. Add ` +
              `"${name}": "<version>" under "workspaces.catalog".`,
          );
        }
      }
    }
  }
  for (const name of Object.keys(catalog)) {
    if (!used.has(name)) {
      problems.push(`package.json: catalog entry "${name}" is not used by any package.json. Remove it.`);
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
        // Reserved folders (apps/connectors) have no package.json yet.
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
  const problems = [
    ...findBoundaryProblems(manifests),
    ...findCatalogProblems(manifests, readCatalog(manifests["."])),
    ...findTrustProblems(manifests["."]),
  ];
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error('\nSee .agents/skills/arquitetura/SKILL.md, section "Quem pode importar quem", and ADR-0015.');
    return 1;
  }
  console.log(
    `check:deps: ${Object.keys(manifests).length} package.json inside the boundaries, all versions in the catalog, ` +
      "no install script trusted",
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
