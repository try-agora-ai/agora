// #260: what the proof compares between the real services and the fakes: the shape of each answer, the paths of its
// fields and their types, by route. A shape holds no value, so the report built from it holds nothing of the accounts.

/** The shapes seen by route (`METHOD /template status`): each entry a `path: type`. */
export type Shapes = Map<string, Set<string>>;

export type ShapeComparison = {
  /** False when the real service answered something the recorded answers never had. */
  ok: boolean;
  /** The routes both sides answered, with the entries only one of them had; a route with none is left out. */
  routes: { route: string; onlyReal: string[]; onlyRecorded: string[] }[];
  /** The routes only the real service answered: the fakes never gave the tests such an answer. */
  onlyReal: string[];
  /** The routes only the fakes answered: told, not a failure, as the fakes' recorded content is wider. */
  onlyRecorded: string[];
};

const typeOf = (value: unknown): string =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "object" ? "object" : typeof value;

/**
 * The `path: type` entries of a JSON value, sorted. An array's items share the path `[]`. A field named in `maps` is a
 * map whose keys are the account's own words (Notion's `properties`, by the names of a database's columns): its keys
 * share the path `*`.
 */
export function shapeOf(value: unknown, options: { maps: string[] }): string[] {
  const entries = new Set<string>();
  const walk = (current: unknown, path: string, isMap: boolean) => {
    entries.add(`${path === "" ? "$" : path}: ${typeOf(current)}`);
    if (Array.isArray(current)) {
      for (const item of current) walk(item, `${path}[]`, false);
    } else if (current !== null && typeof current === "object") {
      for (const [key, child] of Object.entries(current)) {
        const childPath = `${path === "" ? "" : `${path}.`}${isMap ? "*" : key}`;
        walk(child, childPath, !isMap && options.maps.includes(key));
      }
    }
  };
  walk(value, "", false);
  // By path, then by type: a path's fields follow it, whatever character comes after it.
  const path = (entry: string) => entry.slice(0, entry.lastIndexOf(": "));
  return [...entries].sort((a, b) => {
    const [pathA, pathB] = [path(a), path(b)];
    return pathA < pathB ? -1 : pathA > pathB ? 1 : a.localeCompare(b);
  });
}

// The literal segments of the paths the Connectors call; any other segment is an id (of a page, a file, a tab's range).
const LITERALS = new Set([
  "v1",
  "v3",
  "v4",
  "drive",
  "pages",
  "databases",
  "data_sources",
  "blocks",
  "children",
  "query",
  "search",
  "files",
  "export",
  "drives",
  "changes",
  "startPageToken",
  "spreadsheets",
  "values",
  "token",
  "upload",
]);

// The parameters that make one call another kind of call: a download rather than the file's metadata, the corpus a
// list searches, the format of an export. Their values are Google's words, never the account's.
const KINDS = ["alt", "corpora", "mimeType"];

/** The route of a call: its method and its path with each id as `:id`, and the parameters that tell its kind. */
export function routeOf(method: string, path: string): string {
  const url = new URL(path, "http://route");
  const template = url.pathname
    .split("/")
    .map((segment) => (segment === "" || LITERALS.has(segment) ? segment : ":id"))
    .join("/");
  const kinds = KINDS.flatMap((name) => {
    const value = url.searchParams.get(name);
    return value === null ? [] : [`${name}=${value}`];
  });
  return `${method} ${template}${kinds.length === 0 ? "" : `?${kinds.join("&")}`}`;
}

const sorted = (values: Iterable<string>) => [...values].sort();

/** What the real service answered against what the fakes answered, route by route. */
export function compareShapes(real: Shapes, recorded: Shapes): ShapeComparison {
  const routes: ShapeComparison["routes"] = [];
  for (const route of sorted(real.keys())) {
    const theirs = recorded.get(route);
    const ours = real.get(route);
    if (theirs === undefined || ours === undefined) continue;
    const onlyReal = sorted([...ours].filter((entry) => !theirs.has(entry)));
    const onlyRecorded = sorted([...theirs].filter((entry) => !ours.has(entry)));
    if (onlyReal.length > 0 || onlyRecorded.length > 0) routes.push({ route, onlyReal, onlyRecorded });
  }
  const onlyReal = sorted([...real.keys()].filter((route) => !recorded.has(route)));
  const onlyRecorded = sorted([...recorded.keys()].filter((route) => !real.has(route)));
  const ok = onlyReal.length === 0 && routes.every((route) => route.onlyReal.length === 0);
  return { ok, routes, onlyReal, onlyRecorded };
}
