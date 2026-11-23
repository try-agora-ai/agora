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
// `experiments/` is investigation code and is not part of the workspace (ADR-0015).
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

// Every list says what a field may hold, and anything missing from it is refused: a new dependency needs a line
// here, so it is a decision the review sees (#30). A field with no list holds nothing.
const TOOLS = ["@types/node", "typescript", "vitest"];

export const BOUNDARIES = {
  "packages/contracts": {
    dependencies: ["zod"],
    devDependencies: ["typescript", "vitest"],
  },
  "packages/domain": {
    // ADR-0034: of Temporal, only the client, for the adapter that launches runs; the worker is apps/run-worker.
    // ADR-0033: and the client's OpenTelemetry interceptor, which carries the trace into the workflow.
    // ADR-0020: Better Auth and pi live here, each behind a port, and the apps reach them through this package.
    dependencies: [
      "@agora/contracts",
      "drizzle-orm",
      "pg",
      "@redis/client",
      "better-auth",
      "@earendil-works/pi-agent-core",
      "@earendil-works/pi-ai",
      "@temporalio/client",
      "@temporalio/interceptors-opentelemetry-v2",
      // ADR-0063: the MCP client, behind the ToolServer port, in adapters/mcp only.
      "@modelcontextprotocol/client",
      // ADR-0124: Web Push (VAPID and payload encryption), behind the WebPush port, in adapters/web-push only.
      "web-push",
      // ADR-0138: the LiveKit server SDK (rooms, join tokens, webhooks), behind the CallMedia port, in adapters/livekit only.
      "livekit-server-sdk",
    ],
    // ADR-0063: the MCP server only for the fake Linear of the tests, in src/testing.
    devDependencies: [...TOOLS, "@types/pg", "@types/web-push", "drizzle-kit", "@modelcontextprotocol/server"],
  },
  // ADR-0033: the only package that imports OpenTelemetry, and it imports nothing else.
  "packages/telemetry": {
    dependencies: [/^@opentelemetry\//],
    devDependencies: TOOLS,
  },
  // The transport shell of HTTP: the database, Redis, the login, the models and Temporal come through @agora/domain.
  "apps/api": {
    dependencies: [
      "@agora/contracts",
      "@agora/domain",
      "@agora/telemetry",
      "hono",
      "@hono/node-server",
      "@hono/zod-validator",
      "zod",
    ],
    devDependencies: TOOLS,
  },
  // The transport shell of Temporal (#18): the database, the login and the models come through @agora/domain.
  "apps/run-worker": {
    dependencies: [
      "@agora/contracts",
      "@agora/domain",
      "@agora/telemetry",
      "@temporalio/activity",
      "@temporalio/client",
      "@temporalio/common",
      "@temporalio/interceptors-opentelemetry-v2",
      "@temporalio/worker",
      "@temporalio/workflow",
      "zod",
    ],
    devDependencies: [...TOOLS, "@temporalio/testing"],
  },
  // #244: another service with its own database (ADR-0004), so it holds its own Drizzle and pg; of @agora/domain only
  // the platform's helpers (logger, migrations, ids). The S3 SDK lives in its adapter.
  "apps/connectors": {
    dependencies: [
      "@agora/contracts",
      "@agora/domain",
      "@agora/telemetry",
      "@aws-sdk/client-s3",
      "@hono/node-server",
      "@temporalio/activity",
      "@temporalio/client",
      "@temporalio/interceptors-opentelemetry-v2",
      "@temporalio/worker",
      "@temporalio/workflow",
      "drizzle-orm",
      "hono",
      "pg",
      "zod",
    ],
    // #317: `historyToJSON`, for the histories the replay of the syncs' workflows reads.
    devDependencies: [...TOOLS, "@temporalio/common", "@temporalio/testing", "@types/pg", "drizzle-kit"],
  },
  // #1216 (ADR-0140): the call's voice bridge, a service with no database and no Valkey: of @agora/domain only the
  // logger; the LiveKit client (a native binary) lives in its adapter.
  "apps/call-bridge": {
    dependencies: ["@agora/contracts", "@agora/domain", "@agora/telemetry", "@livekit/rtc-node", "zod"],
    devDependencies: TOOLS,
  },
  // #1243 (ADR-0144): the meeting gateway, a service with no database and no Valkey: of @agora/domain only the logger.
  // The LiveKit client lives in its livekit adapter; the vendored @vibeconferencing/calls (MIT, a workspace package
  // under apps/meeting-gateway/vendor, left out of these lists as third-party code) and playwright-core in its browser
  // adapter.
  "apps/meeting-gateway": {
    dependencies: [
      "@agora/contracts",
      "@agora/domain",
      "@agora/telemetry",
      "@livekit/rtc-node",
      "@vibeconferencing/calls",
      "playwright-core",
      "zod",
    ],
    devDependencies: TOOLS,
  },
  "apps/web": {
    dependencies: [
      "@agora/contracts",
      "hono",
      "zod",
      "react",
      "react-dom",
      "radix-ui",
      "class-variance-authority",
      "cn",
      "lucide-react",
      "tailwindcss",
      "@tailwindcss/vite",
      "tw-animate-css",
      "@fontsource-variable/figtree",
      "@fontsource/instrument-serif",
      // #314: the Markdown of an agent's reply, read into a tree the web renders itself, never as HTML.
      "mdast-util-from-markdown",
      "mdast-util-gfm",
      "micromark-extension-gfm",
      // ADR-0138 (#1215): the audio of the call inside the Room, behind the CallAudio port, in livekit-call-audio.tsx only.
      "@livekit/components-react",
      "livekit-client",
    ],
    // The API client type is type-only, so @agora/api is a devDependency; @agora/domain is never one.
    devDependencies: [
      ...TOOLS,
      "@agora/api",
      "vite",
      "@vitejs/plugin-react",
      "jsdom",
      "@testing-library/jest-dom",
      "@testing-library/react",
      "@types/react",
      "@types/mdast",
      "@types/react-dom",
      "shadcn",
    ],
  },
};

const allows = (entry, name) => (entry instanceof RegExp ? entry.test(name) : entry === name);

/** @param {Record<string, object>} manifests package.json contents by directory (`"."` is the root) */
export function findBoundaryProblems(manifests, boundaries = BOUNDARIES) {
  const problems = [];
  for (const [dir, manifest] of Object.entries(manifests)) {
    if (dir === ".") continue;
    const lists = boundaries[dir];
    if (lists === undefined) {
      problems.push(
        `${dir}/package.json: the package has no list of allowed dependencies. Add one to BOUNDARIES in ` +
          "scripts/check-deps.mjs, with what each field may hold.",
      );
      continue;
    }
    for (const field of FIELDS) {
      for (const name of Object.keys(manifest[field] ?? {})) {
        if ((lists[field] ?? []).some((entry) => allows(entry, name))) continue;
        problems.push(
          `${dir}/package.json: "${name}" is not allowed in ${field}. Remove it and reach that code through ` +
            "the package that owns it; if it does belong here, add it to the list of this package in " +
            "scripts/check-deps.mjs.",
        );
      }
    }
  }
  return problems;
}

/** The version catalog: `workspaces.catalog` of the root package.json, empty when there is none. */
export function readCatalog(rootManifest) {
  return rootManifest?.workspaces?.catalog ?? {};
}

// One or more comparators (`^1.2.3`, `>=1.2 <2`, `1.0.0-beta.1`) or hyphen ranges (`1.2.0 - 1.4`), joined by spaces
// or `||`, as node-semver reads them. Anything else names where the code comes from (`npm:other@1`, `git+…`,
// `file:`, `link:`, a URL, `user/repo`) or a moving tag. `Bun.semver` cannot decide it: it takes `latest`, and any
// text it does not parse, for "any version".
const VERSION = String.raw`v?(?:\d+|[xX*])(?:\.(?:\d+|[xX*])){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?`;
const COMPARATOR = String.raw`(?:${VERSION}\s+-\s+${VERSION}|(?:[\^~]|[<>]=?|=)?${VERSION})`;
const VERSION_RANGE = new RegExp(String.raw`^\s*${COMPARATOR}(?:\s*(?:\|\|\s*)?${COMPARATOR})*\s*$`);

/**
 * The fields where a version can point to another package without any dependency name changing: the catalog, and
 * `overrides` and `resolutions` (Bun reads both). Not covered: the alias in a `bun add npm:…` that lands in a
 * package.json, which the catalog rule already refuses, and `npx -y` in a script, which stays with the review.
 *
 * @param {Record<string, object>} manifests package.json contents by directory (`"."` is the root)
 */
export function findSourceProblems(manifests) {
  const problems = [];
  for (const [dir, manifest] of Object.entries(manifests)) {
    const file = dir === "." ? "package.json" : `${dir}/package.json`;
    const fields = [
      ["workspaces.catalog", dir === "." ? readCatalog(manifest) : {}],
      ["overrides", manifest.overrides ?? {}],
      ["resolutions", manifest.resolutions ?? {}],
    ];
    for (const [field, entries] of fields) {
      for (const [name, spec] of Object.entries(entries)) {
        if (typeof spec === "string" && VERSION_RANGE.test(spec)) continue;
        problems.push(
          `${file}: "${name}" in ${field} is ${JSON.stringify(spec)}, which is not a version range. It installs ` +
            "other code under a name the review already knows. Declare the package you want under its own name, " +
            'with a version range, and say so in a "Dependência nova:" line of the pull request description.',
        );
      }
    }
  }
  return problems;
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
    ...findSourceProblems(manifests),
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
