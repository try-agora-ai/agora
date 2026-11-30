// #1430: the fake-API journeys (library-reflow, web-chunks) answer the API themselves and fail on any read they do not
// script. Three times (#1366, #1421, #1430) a page gained a read, the journeys were not run in the pull request
// (ADR-0092) and only the push on development caught it. This check runs in every pull request: each GET the web's
// typed client makes is either scripted by a fake API or listed in e2e/fake-api-reads.json as read by no page those
// journeys open. A new read has to take one of the two sides, in the diff, where the review sees it.
//
// Usage: `node scripts/check-fake-api-reads.mjs`, as `bun run check:fake-api-reads`, one of the static checks.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const LIST = "e2e/fake-api-reads.json";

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
    [...source.matchAll(new RegExp(String.raw`\b${start}${CHAIN}\s*\.\s*\$get\s*\(`, "g"))].map(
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
export function scriptedReads(sources) {
  const routes = new Set();
  for (const { source } of sources) {
    for (const m of source.matchAll(/\bget\(\s*(["'`])(\/[^"'`]*)\1/g)) routes.add(routeOf(m[2]));
    for (const m of source.matchAll(/(["'`])GET \/api(\/[^"'`]*)\1/g)) routes.add(routeOf(m[2]));
  }
  return routes;
}

/** The problems, one message each: an unscripted read missing from the list, and a list entry that no longer holds. */
export function fakeApiReadProblems(reads, scripted, list) {
  const problems = [];
  const listed = new Map(list.notReadByFakeApiJourneys.map((entry) => [routeOf(entry.replace(/^GET /, "")), entry]));
  for (const read of reads) {
    if (scripted.has(read.route) || listed.has(read.route)) continue;
    problems.push(
      `GET ${read.path} (${read.file}) is a read no fake API scripts: script it in e2e/support/library-reflow-fixtures.ts or e2e/web-chunks.spec.ts if a page those journeys open reads it, or list it in ${LIST} if none does`,
    );
  }
  const read = new Set(reads.map((r) => r.route));
  for (const [route, entry] of listed) {
    if (scripted.has(route)) problems.push(`${LIST} lists ${entry}, which a fake API scripts: remove it from the list`);
    else if (!read.has(route))
      problems.push(`${LIST} lists ${entry}, which the web client does not read: remove it from the list`);
  }
  return problems;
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
  const calls = web.reduce((n, { source }) => n + (source.match(/\.\s*\$get\s*\(/g) ?? []).length, 0);
  const counted = web.reduce((n, { source }) => n + getCalls(source).length, 0);
  const problems =
    calls === counted
      ? []
      : [`check-fake-api-reads: ${calls} calls to $get in apps/web/src, ${counted} read; teach webReads the new shape`];
  const scripted = scriptedReads(sourcesIn("e2e/", (file) => /\.ts$/.test(file) && !/\.test\.ts$/.test(file)));
  const list = JSON.parse(readFileSync(`${root}${LIST}`, "utf8"));
  return [...problems, ...fakeApiReadProblems(reads, scripted, list)];
}

if (import.meta.main) {
  const problems = checkRepository();
  for (const problem of problems) console.error(problem);
  console.log(`check:fake-api-reads: ${problems.length} problem(s)`);
  if (problems.length > 0) process.exit(1);
}
