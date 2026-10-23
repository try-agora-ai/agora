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

/** The type of a JSON value, or of an answer that is not JSON: the closed vocabulary of a shape's types. */
const TYPES = ["string", "number", "boolean", "object", "array", "null", "not json"] as const;
type ShapeType = (typeof TYPES)[number];

const typeOf = (value: unknown): ShapeType => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  const type = typeof value;
  return type === "string" || type === "number" || type === "boolean" ? type : "object";
};

// A field's name as a service's own words name it (`access_token`, `mimeType`): a key that is anything else, as an
// account's text or a token may be, is not one. A segment of a path is such a name or a map's `*`, then its arrays' `[]`.
const SEGMENT = String.raw`(?:[A-Za-z_][A-Za-z0-9_]{0,63}|\*)(?:\[\])*`;
const PATH = String.raw`(?:\$|(?:\[\])+(?:\.${SEGMENT})*|${SEGMENT}(?:\.${SEGMENT})*)`;
const SAFE_ENTRY = new RegExp(`^${PATH}: (?:${TYPES.join("|")})$`);
const SAFE_PATH = new RegExp(`^${PATH}$`);

/** Whether `entry` is a `path: type` of plain names of fields and a type of the closed vocabulary, and nothing else. */
export const isSafeEntry = (entry: string): boolean => SAFE_ENTRY.test(entry);

/** Whether `path` is a path of an entry of the safe form (`isSafeEntry`), without its type. */
export const isSafePath = (path: string): boolean => SAFE_PATH.test(path);

/** The names of fields of a path, in order: its segments without their arrays' `[]`; `$` and a map's `*` name none. */
export const namesOf = (path: string): string[] => path.split(".").map((segment) => segment.replace(/(?:\[\])+$/, ""));

/**
 * The names of fields the recorded answers have, on any route: the closed list of the names a report may tell, as the
 * fakes the proof runs on answer them, so a name only a real service answers (its text, which may be anything, a
 * secret it echoes among them) is never told.
 */
export function knownNames(shapes: Shapes): string[] {
  const names = new Set<string>();
  for (const entries of shapes.values()) {
    for (const entry of entries) {
      for (const name of namesOf(entry.slice(0, entry.lastIndexOf(": ")))) {
        if (name !== "" && name !== "$" && name !== "*") names.add(name);
      }
    }
  }
  return [...names].sort();
}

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
// list searches, the format of an export. Their values are Google's words, never the account's: the ones the
// Connectors' Drive adapter asks for.
const KINDS = new Map<string, ReadonlySet<string>>([
  ["alt", new Set(["media"])],
  ["corpora", new Set(["user", "drive", "allDrives"])],
  ["mimeType", new Set(["text/markdown", "text/plain"])],
]);
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/** The route of a call: its method and its path with each id as `:id`, and the parameters that tell its kind. */
export function routeOf(method: string, path: string): string {
  const url = new URL(path, "http://route");
  const template = url.pathname
    .split("/")
    .map((segment) => (segment === "" || LITERALS.has(segment) ? segment : ":id"))
    .join("/");
  const kinds = [...KINDS.keys()].flatMap((name) => {
    const value = url.searchParams.get(name);
    return value === null ? [] : [`${name}=${value}`];
  });
  return `${method} ${template}${kinds.length === 0 ? "" : `?${kinds.join("&")}`}`;
}

/**
 * Whether `route` is a route as `routeOf` makes it, then a status: a method, the literal segments and `:id`, and the
 * parameters of a kind with one of their known values, and nothing else.
 */
export function isSafeRoute(route: string): boolean {
  const match = /^([A-Z]+) ([^ ?]+)(?:\?([^ ]+))? [1-5]\d\d$/.exec(route);
  if (match === null) return false;
  const [, method = "", template = "", query] = match;
  const segments = template.split("/");
  return (
    METHODS.has(method) &&
    segments[0] === "" &&
    segments.slice(1).every((segment) => segment === "" || segment === ":id" || LITERALS.has(segment)) &&
    (query === undefined ||
      query.split("&").every((pair) => {
        const [name = "", value = "", ...rest] = pair.split("=");
        return rest.length === 0 && KINDS.get(name)?.has(value) === true;
      }))
  );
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
