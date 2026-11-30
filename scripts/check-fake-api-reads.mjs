// #1430: the fake-API journeys (library-reflow, web-chunks) answer the API themselves and fail on any read they do not
// script. Three times (#1366, #1421, #1430) a page gained a read, the journeys were not run in the pull request
// (ADR-0092) and only the push on development caught it. This check runs in every pull request: for each fake API,
// each GET the web's typed client makes is either scripted by that fake API or listed in e2e/fake-api-reads.json as
// read by no page of that journey. A new read has to take a side for each journey, in the diff, where the review sees
// it. It checks routes only: the values a route is scripted with (an id, a query) are the journey's to check.
//
// Usage: `node scripts/check-fake-api-reads.mjs`, as `bun run check:fake-api-reads`, one of the static checks.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const LIST = "e2e/fake-api-reads.json";

/** Each journey that answers the API itself: the file that routes its requests and the one that scripts its reads. */
export const FAKE_APIS = [
  {
    journey: "library-reflow",
    router: "e2e/support/library-reflow.ts",
    routes: "e2e/support/library-reflow-fixtures.ts",
  },
  { journey: "web-chunks", router: "e2e/web-chunks.spec.ts", routes: "e2e/web-chunks.spec.ts" },
];

// The call of the GET method, `.$get(` or `["$get"](`.
const GET = String.raw`\s*(?:\.\s*\$get|\[\s*["'\`]\$get["'\`]\s*\])\s*\(`;
// One step of the client chain: `.name` or `["name"]`; `$get` and the other verbs start with `$`, so they never match.
const SEGMENT = String.raw`\s*(?:\.\s*[A-Za-z_][\w]*|\[\s*"[^"]*"\s*\])`;
const CHAIN = `((?:${SEGMENT})*)`;

const segments = (chain) => [...chain.matchAll(/\.\s*([A-Za-z_]\w*)|\[\s*"([^"]*)"\s*\]/g)].map((m) => m[1] ?? m[2]);

/** The route of a path, a client chain or a list entry, with every parameter as `:` and without the query. */
export const routeOf = (path) =>
  `/${path
    .split("?")[0]
    .split("/")
    .filter(Boolean)
    .map((segment) => (segment.startsWith(":") || segment.includes("${") ? ":" : segment))
    .join("/")}`;

/** The path of each `$get` call of the typed client in one source, repeats included. */
function getCalls(source) {
  const prefixes = { client: "" };
  // A local helper that returns part of the chain: `const room = (client: ApiClient) => client.rooms[":roomId"].memory;`
  for (const m of source.matchAll(new RegExp(String.raw`const (\w+) = \(client\b[^)]*\)\s*=>\s*client${CHAIN};`, "g")))
    prefixes[`${m[1]}\\(client\\)`] = m[2];
  return Object.entries(prefixes).flatMap(([start, prefix]) =>
    [...source.matchAll(new RegExp(String.raw`\b${start}${CHAIN}${GET}`, "g"))].map(
      (m) => `/${[...segments(prefix), ...segments(m[1])].join("/")}`,
    ),
  );
}

/** Each GET of the typed client in the given sources, as `{ route, path, file }`, sorted by route. */
export function webReads(sources) {
  const reads = new Map();
  for (const { path: file, source } of sources)
    for (const path of getCalls(source)) reads.set(routeOf(path), { route: routeOf(path), path, file });
  return [...reads.values()].sort((a, b) => a.route.localeCompare(b.route));
}

/** Each GET a fake API scripts: `get("/path", …)` (library-reflow's fixtures) or a `"GET /api/path"` key. */
export function scriptedReads(source) {
  const routes = new Set();
  for (const m of source.matchAll(/\bget\(\s*(["'`])(\/[^"'`]*)\1/g)) routes.add(routeOf(m[2]));
  for (const m of source.matchAll(/(["'`])GET \/api(\/[^"'`]*)\1/g)) routes.add(routeOf(m[2]));
  return routes;
}

/**
 * The problems, one message each, for each fake API (`{ journey, routes, scripted }`): a read of the web it neither
 * scripts nor lists, and a list entry that no longer holds. A route another journey scripts does not count: each
 * journey answers only from its own routes.
 */
export function fakeApiReadProblems(reads, fakeApis, list) {
  const problems = [];
  const read = new Set(reads.map((r) => r.route));
  for (const { journey, routes, scripted } of fakeApis) {
    const entries = list.notReadBy[journey] ?? [];
    const listed = new Map(entries.map((entry) => [routeOf(entry.replace(/^GET /, "")), entry]));
    for (const r of reads) {
      if (scripted.has(r.route) || listed.has(r.route)) continue;
      problems.push(
        `GET ${r.path} (${r.file}) is a read the fake API of ${journey} does not script: script it in ${routes} if a page that journey opens reads it, or list it under "${journey}" in ${LIST} if none does`,
      );
    }
    for (const [route, entry] of listed) {
      if (scripted.has(route))
        problems.push(`${LIST} lists ${entry} under "${journey}", which scripts it: remove it from the list`);
      else if (!read.has(route))
        problems.push(`${LIST} lists ${entry} under "${journey}", which the web client does not read: remove it`);
    }
  }
  for (const journey of Object.keys(list.notReadBy))
    if (!fakeApis.some((api) => api.journey === journey)) problems.push(`${LIST} names "${journey}", not a fake API`);
  return problems;
}

/** The e2e files that answer every request, or every API request, themselves: each one has to be a known fake API. */
export function unknownFakeApis(sources) {
  return sources
    .filter(({ source }) => /\.route\(\s*["'`]\*\*\/(?:\*|api\/\*\*)["'`]/.test(source) && /\.fulfill\(/.test(source))
    .filter(({ path }) => !FAKE_APIS.some((api) => api.router === path))
    .map(({ path }) => `${path} answers the API itself: add it to FAKE_APIS in scripts/check-fake-api-reads.mjs`);
}

const sourcesIn = (dir, keep) =>
  readdirSync(new URL(dir, `file://${root}`), { recursive: true })
    .filter(keep)
    .sort()
    .map((file) => ({ path: `${dir}${file}`, source: readFileSync(`${root}${dir}${file}`, "utf8") }));

/** The web's production sources: tests and their helpers fake the API themselves and do not count. */
const webSources = () =>
  sourcesIn(
    "apps/web/src/",
    (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.startsWith("testing/"),
  );

/** The problems of the repository, plus a `$get` the parser did not read: a call it cannot see would pass unchecked. */
export function checkRepository() {
  const web = webSources();
  const reads = webReads(web);
  const calls = web.reduce((n, { source }) => n + (source.match(/\$get\b/g) ?? []).length, 0);
  const counted = web.reduce((n, { source }) => n + getCalls(source).length, 0);
  const problems =
    calls === counted
      ? []
      : [
          `check-fake-api-reads: ${calls} mentions of $get in apps/web/src, ${counted} read; teach webReads the new shape`,
        ];
  const e2e = sourcesIn("e2e/", (file) => /\.ts$/.test(file) && !/\.test\.ts$/.test(file));
  const fakeApis = FAKE_APIS.map((api) => ({
    ...api,
    scripted: scriptedReads(readFileSync(`${root}${api.routes}`, "utf8")),
  }));
  const list = JSON.parse(readFileSync(`${root}${LIST}`, "utf8"));
  return [...problems, ...unknownFakeApis(e2e), ...fakeApiReadProblems(reads, fakeApis, list)];
}

if (import.meta.main) {
  const problems = checkRepository();
  for (const problem of problems) console.error(problem);
  console.log(`check:fake-api-reads: ${problems.length} problem(s)`);
  if (problems.length > 0) process.exit(1);
}
