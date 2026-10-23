import { expect, it } from "vitest";
import { compareShapes, isSafeEntry, isSafeRoute, knownNames, routeOf, shapeOf } from "./shape.ts";

// fails if: a value, a property's name or a title of the account goes into the shape, which goes to the report
it("a shape is the paths and the types of an answer, without its values", () => {
  const answer = {
    object: "page",
    url: null,
    in_trash: false,
    properties: { "Secret plan": { type: "title", title: [{ plain_text: "Secret plan" }] } },
    results: [{ id: 7 }, { id: "a" }],
    values: [["a", "b"]],
  };

  expect(shapeOf(answer, { maps: ["properties"] })).toEqual([
    "$: object",
    "in_trash: boolean",
    "object: string",
    "properties: object",
    "properties.*: object",
    "properties.*.title: array",
    "properties.*.title[]: object",
    "properties.*.title[].plain_text: string",
    "properties.*.type: string",
    "results: array",
    "results[]: object",
    "results[].id: number",
    "results[].id: string",
    "url: null",
    "values: array",
    "values[]: array",
    "values[][]: string",
  ]);
  expect(JSON.stringify(shapeOf(answer, { maps: ["properties"] }))).not.toContain("Secret plan");
});

// fails if: two calls of the same kind count as different routes for their ids, or an id or a query goes to the report
it.each([
  ["GET", "/v1/pages/1a2b3c4d-0001-4000-8000-000000000001", "GET /v1/pages/:id"],
  [
    "GET",
    "/v1/blocks/1a2b3c4d00014000800000000000beef/children?page_size=100&start_cursor=abc",
    "GET /v1/blocks/:id/children",
  ],
  ["POST", "/v1/data_sources/1a2b3c4d-0d51-4000-8000-000000000d51/query", "POST /v1/data_sources/:id/query"],
  ["POST", "/v1/search", "POST /v1/search"],
  [
    "GET",
    "/drive/v3/files/1Benefits00000000000000000pdf?alt=media&supportsAllDrives=true",
    "GET /drive/v3/files/:id?alt=media",
  ],
  [
    "GET",
    "/drive/v3/files?corpora=drive&driveId=0AEng&q=%27x%27+in+parents&pageSize=1000",
    "GET /drive/v3/files?corpora=drive",
  ],
  [
    "GET",
    "/drive/v3/files/1Vacation/export?mimeType=text%2Fmarkdown&supportsAllDrives=true",
    "GET /drive/v3/files/:id/export?mimeType=text/markdown",
  ],
  [
    "GET",
    "/v4/spreadsheets/1Regional/values/%27Offices%27!1%3A50001?majorDimension=ROWS",
    "GET /v4/spreadsheets/:id/values/:id",
  ],
  ["GET", "/drive/v3/changes/startPageToken?supportsAllDrives=true", "GET /drive/v3/changes/startPageToken"],
  ["POST", "/token", "POST /token"],
])("%s %s is the route %s, of the safe form", (method, path, route) => {
  expect(routeOf(method, path)).toBe(route);
  expect(isSafeRoute(`${route} 200`)).toBe(true);
});

// fails if: a route or an entry with a word that is not the proof's own reaches the report (a value of a kind of call,
// a segment no Connector calls, a name of a field that is not a plain name, a type out of the vocabulary)
it.each([
  ["route", "GET /drive/v3/files?alt=media&corpora=user 200", true],
  ["route", "GET /drive/v3/files?alt=ya29.canary 200", false],
  ["route", "GET /drive/v3/files?constructor=media 200", false],
  ["route", "GET /v1/canary/:id 200", false],
  ["route", "GET /v1/pages/:id", false],
  ["entry", "[][].properties.*.title[]: array", true],
  ["entry", "$: not json", true],
  ["entry", "exportLinks.text/markdown: string", false],
  ["entry", "files[].id: ya29.canary", false],
  ["entry", "access_token: number boolean", false],
] as const)("the %s %s is safe: %s", (kind, text, safe) => {
  expect((kind === "route" ? isSafeRoute : isSafeEntry)(text)).toBe(safe);
});

// fails if: the proof passes when the real service answers a path or a type the recorded answers never had, or a route
// they never answered; or fails for what only the recorded answers have, which is the fakes' wider content
it("a difference is what the real service answered that the recorded answers did not", () => {
  const real = new Map([
    ["GET /v1/pages/:id 200", new Set(["$: object", "url: null", "request_id: string"])],
    ["GET /v1/users/me 200", new Set(["$: object"])],
  ]);
  const recorded = new Map([
    ["GET /v1/pages/:id 200", new Set(["$: object", "url: string"])],
    ["POST /v1/search 200", new Set(["$: object"])],
  ]);

  expect(compareShapes(real, recorded)).toEqual({
    ok: false,
    routes: [
      { route: "GET /v1/pages/:id 200", onlyReal: ["request_id: string", "url: null"], onlyRecorded: ["url: string"] },
    ],
    onlyReal: ["GET /v1/users/me 200"],
    onlyRecorded: ["POST /v1/search 200"],
  });
});

// fails if: the same answers on both sides are taken as a difference
it("the same shapes on both sides are no difference", () => {
  const shapes = new Map([["POST /v1/search 200", new Set(["$: object"])]]);

  expect(compareShapes(shapes, new Map(shapes))).toEqual({ ok: true, routes: [], onlyReal: [], onlyRecorded: [] });
});

// fails if: what only the recorded answers have fails the proof
it("what only the recorded answers have is told, and does not fail the proof", () => {
  const real = new Map([["POST /v1/search 200", new Set(["$: object"])]]);
  const recorded = new Map([["POST /v1/search 200", new Set(["$: object", "type: string"])]]);

  expect(compareShapes(real, recorded)).toEqual({
    ok: true,
    routes: [{ route: "POST /v1/search 200", onlyReal: [], onlyRecorded: ["type: string"] }],
    onlyReal: [],
    onlyRecorded: [],
  });
});

// fails if: the names the report may tell are not every name of a field the recorded answers have, on any route, and
// only those: a map's `*`, the root `$` or an array's `[]` taken for a name, or a name of the real side's let in
it("the names a report may tell are the names of fields the recorded answers have", () => {
  const recorded = new Map([
    ["POST /token 200", new Set(["$: object", "access_token: string"])],
    ["POST /v1/search 200", new Set(["[][].values: array", "results[].properties.*.title[]: object"])],
  ]);

  expect(knownNames(recorded)).toEqual(["access_token", "properties", "results", "title", "values"]);
});
