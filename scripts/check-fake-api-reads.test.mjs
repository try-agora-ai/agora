import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeApiReadProblems, scriptedReads, unknownFakeApis, webReads } from "./check-fake-api-reads.mjs";

const api = (body) => ({ path: "apps/web/src/lib/api.ts", source: body });

test("webReads finds each GET of the typed client, with the parameters as placeholders", () => {
  const sources = [
    api(
      [
        "read(() => client.me.$get(undefined, { init: { signal } }), 200, MeResponse);",
        'read(() => client.library.tools[":toolId"].access.$get({ param: { toolId } }), 200, X);',
        "read(() => client.library.tools.access.$get({ query: { agentId } }), 200, X);",
        'act(() => client.library.tools[":toolId"].access[":agentId"].$put({ param, json }), noContent);',
        'read(() => client.billing["agent-caps"].$get({}, {}), 200, Y);',
      ].join("\n"),
    ),
  ];
  assert.deepEqual(
    webReads(sources).map((read) => read.route),
    ["/billing/agent-caps", "/library/tools/:/access", "/library/tools/access", "/me"],
  );
});

test("webReads follows a local helper that returns part of the client chain", () => {
  const source = [
    'const room = (client: ApiClient) => client.rooms[":roomId"].memory;',
    "send(() => room(client).$get({ param: { roomId } }), RoomMemoryResponse);",
    'send(() => room(client)[":memoryId"].history.$get({ param }), MemoryHistoryResponse);',
    "send(() => room(client).$post({ param }), RoomEvent);",
  ].join("\n");
  assert.deepEqual(
    webReads([{ path: "apps/web/src/lib/room-memory.ts", source }]).map((read) => read.route),
    ["/rooms/:/memory", "/rooms/:/memory/:/history"],
  );
});

test("scriptedReads reads both shapes the fake APIs script a GET in, without the query", () => {
  const source = [
    'get("/me", "MeResponse", {});',
    `get(\`/library/tools/\${ids.tool}/agents\`, "ToolUsersResponse", {});`,
    'get("/rooms?archived=true", "RoomListResponse", { rooms: [] });',
    'routes["POST /api/library/tools"] = {};',
    '"GET /api/feedback": FEEDBACK_AVAILABLE,',
    `[\`GET /api/rooms/\${ROOM.id}/events\`]: reply,`,
  ].join("\n");
  assert.deepEqual([...scriptedReads(source)].sort(), [
    "/feedback",
    "/library/tools/:/agents",
    "/me",
    "/rooms",
    "/rooms/:/events",
  ]);
});

const reflow = (routes) => ({ journey: "library-reflow", routes: "fixtures.ts", scripted: new Set(routes) });
const chunks = (routes) => ({ journey: "web-chunks", routes: "web-chunks.spec.ts", scripted: new Set(routes) });

// fails if: a read the web client gains (#1366, #1421, #1430) passes without a fake API scripting it or a decision
// that no page of that journey makes it
test("a new GET in the web client that a fake API neither scripts nor lists is refused", () => {
  const sources = [
    api(
      [
        "client.library.tools.$get(undefined, {});",
        'client.library.tools[":toolId"].access.$get({ param: { toolId } });',
        "client.library.tools.access.$get({ query: { agentId } });",
      ].join("\n"),
    ),
  ];
  const problems = fakeApiReadProblems(webReads(sources), [reflow(["/library/tools"])], {
    notReadBy: { "library-reflow": ["GET /library/tools/access"] },
  });
  assert.deepEqual(problems, [
    'GET /library/tools/:toolId/access (apps/web/src/lib/api.ts) is a read the fake API of library-reflow does not script: script it in fixtures.ts if a page that journey opens reads it, or list it under "library-reflow" in e2e/fake-api-reads.json if none does',
  ]);
});

// fails if: a route another journey scripts covers a read the journey that makes it does not answer (review of #1430)
test("a route scripted by one fake API does not cover another", () => {
  const sources = [api('client.library.tools[":toolId"].access.$get({ param: { toolId } });')];
  const problems = fakeApiReadProblems(webReads(sources), [reflow([]), chunks(["/library/tools/:/access"])], {
    notReadBy: {},
  });
  assert.deepEqual(problems, [
    'GET /library/tools/:toolId/access (apps/web/src/lib/api.ts) is a read the fake API of library-reflow does not script: script it in fixtures.ts if a page that journey opens reads it, or list it under "library-reflow" in e2e/fake-api-reads.json if none does',
  ]);
});

// fails if: calling the method with brackets hides a read from the check (review of #1430)
test("webReads also reads a GET called with brackets", () => {
  const sources = [api("client.usage[\"$get\"]({ query }, {});\nclient.me['$get'](undefined, {});")];
  assert.deepEqual(
    webReads(sources).map((read) => read.route),
    ["/me", "/usage"],
  );
});

// fails if: the list keeps a read the web no longer makes, or one the fake API already scripts, and hides the next one
test("the list refuses a read the web no longer makes, one the fake API scripts and an unknown journey", () => {
  const sources = [api("client.me.$get(undefined, {});\nclient.waiting.$get(undefined, {});")];
  const problems = fakeApiReadProblems(webReads(sources), [reflow(["/me"])], {
    notReadBy: { "library-reflow": ["GET /me", "GET /gone/:id", "GET /waiting"], "room-viva": [] },
  });
  assert.deepEqual(problems, [
    'e2e/fake-api-reads.json lists GET /me under "library-reflow", which scripts it: remove it from the list',
    'e2e/fake-api-reads.json lists GET /gone/:id under "library-reflow", which the web client does not read: remove it',
    'e2e/fake-api-reads.json names "room-viva", not a fake API',
  ]);
});

// fails if: a new journey answers the API itself and the check never reads its routes
test("an e2e file that answers the API itself must be a known fake API", () => {
  const router = 'await context.route("**/api/**", async (route) => route.fulfill({ status: 200 }));';
  const outside = 'await page.route("https://docs.google.com/**", (route) => route.fulfill({ body: "" }));';
  assert.deepEqual(
    unknownFakeApis([
      { path: "e2e/web-chunks.spec.ts", source: router },
      { path: "e2e/new-journey.spec.ts", source: router },
      { path: "e2e/library-na-room.spec.ts", source: outside },
    ]),
    ["e2e/new-journey.spec.ts answers the API itself: add it to FAKE_APIS in scripts/check-fake-api-reads.mjs"],
  );
});

test("the repository passes: every read of the web is scripted or listed", async () => {
  const { checkRepository } = await import("./check-fake-api-reads.mjs");
  assert.deepEqual(checkRepository(), []);
});
