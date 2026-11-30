import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeApiReadProblems, scriptedReads, webReads } from "./check-fake-api-reads.mjs";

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
  const fixtures = [
    'get("/me", "MeResponse", {});',
    `get(\`/library/tools/\${ids.tool}/agents\`, "ToolUsersResponse", {});`,
    'get("/rooms?archived=true", "RoomListResponse", { rooms: [] });',
    'routes["POST /api/library/tools"] = {};',
  ].join("\n");
  const spec = ['"GET /api/feedback": FEEDBACK_AVAILABLE,', `[\`GET /api/rooms/\${ROOM.id}/events\`]: reply,`].join(
    "\n",
  );
  assert.deepEqual(
    [
      ...scriptedReads([
        { path: "e2e/support/library-reflow-fixtures.ts", source: fixtures },
        { path: "e2e/web-chunks.spec.ts", source: spec },
      ]),
    ].sort(),
    ["/feedback", "/library/tools/:/agents", "/me", "/rooms", "/rooms/:/events"],
  );
});

// fails if: a read the web client gains (#1366, #1421, #1430) passes without a fake API scripting it or a decision
// that no fake-API journey makes it
test("a new GET in the web client that no fake API scripts and the list does not name is refused", () => {
  const sources = [
    api(
      [
        "client.library.tools.$get(undefined, {});",
        'client.library.tools[":toolId"].access.$get({ param: { toolId } });',
        "client.library.tools.access.$get({ query: { agentId } });",
      ].join("\n"),
    ),
  ];
  const problems = fakeApiReadProblems(webReads(sources), new Set(["/library/tools"]), {
    notReadByFakeApiJourneys: ["GET /library/tools/access"],
  });
  assert.deepEqual(problems, [
    "GET /library/tools/:toolId/access (apps/web/src/lib/api.ts) is a read no fake API scripts: script it in e2e/support/library-reflow-fixtures.ts or e2e/web-chunks.spec.ts if a page those journeys open reads it, or list it in e2e/fake-api-reads.json if none does",
  ]);
});

// fails if: the list keeps a read the web no longer makes, or one a fake API already scripts, and hides the next one
test("the list refuses a read the web no longer makes and one a fake API scripts", () => {
  const sources = [api("client.me.$get(undefined, {});\nclient.waiting.$get(undefined, {});")];
  const problems = fakeApiReadProblems(webReads(sources), new Set(["/me"]), {
    notReadByFakeApiJourneys: ["GET /me", "GET /gone/:id", "GET /waiting"],
  });
  assert.deepEqual(problems, [
    "e2e/fake-api-reads.json lists GET /me, which a fake API scripts: remove it from the list",
    "e2e/fake-api-reads.json lists GET /gone/:id, which the web client does not read: remove it from the list",
  ]);
});

test("the repository passes: every read of the web is scripted or listed", async () => {
  const { checkRepository } = await import("./check-fake-api-reads.mjs");
  assert.deepEqual(checkRepository(), []);
});
