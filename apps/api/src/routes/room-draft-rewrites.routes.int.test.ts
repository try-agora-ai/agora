import {
  fromPublicId,
  Problem,
  RewriteDraftResponse,
  RoomCreatedResponse,
  RoomEvent,
  RoomListResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { adjustCredits, setWorkspacePlan } from "@agora/domain";
import { joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { recordMetricsInMemory } from "@agora/telemetry/testing/metrics";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #709 (d), ADR-0084: a draft rewritten by the workspace's model, through the route the composer's "Write with AI"
// calls. The Run Worker's half runs in this process (`FakeDraftRewriter`); its own test is on the Run Worker.

// Before any rewrite: the count is bound to the provider of its first use.
const rewritesCounted = recordMetricsInMemory();

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const cy = { subject: "google-cy", email: "cy@acme.test", name: "Cy" };

const eventId = () => crypto.randomUUID();

const postJson = (app: App, session: Headers, path: string, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function generalOf(app: App, deps: TestDeps, account: typeof ada, name: string) {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(await postJson(app, session, "/workspaces", { name }), 201, WorkspaceResponse);
  const rooms = await expectJson(await app.request("/rooms", { headers: session }), 200, RoomListResponse);
  return { session, roomId: rooms.rooms[0]?.id ?? "", workspaceId: workspace.id };
}

const rewrite = (app: App, session: Headers, roomId: string, body: unknown) =>
  postJson(app, session, `/rooms/${roomId}/draft-rewrites`, body);

/**
 * The workspace out of credits: on a plan of its own with no grant (`enterprise`), and the Trial's promotional credits
 * it was created with (#1352, ADR-0157) spent.
 */
async function outOfCredits(deps: ReturnType<typeof makeTestDeps>, workspaceId: string) {
  const scope = { workspaceId: workspaceId.slice("workspace_".length) };
  await setWorkspacePlan(deps, scope, { plan: "enterprise", actor: "operator:test" });
  const spent = await adjustCredits(deps, scope, {
    idempotencyKey: "trial-spent",
    amountMillicredits: -2_000_000,
    actor: "operator:test",
    reason: "the trial spent",
  });
  if (!spent.ok) throw new Error(spent.error.code);
}

// fails if: the rewrite does not come back in the contract's shape, or its count is not recorded by outcome
it("a draft comes back rewritten, and the rewrite is counted by its outcome", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await generalOf(app, deps, ada, "Acme");
  deps.draftModel.willReply("We ship on Friday.");

  const answered = await expectJson(
    await rewrite(app, session, roomId, { text: "we ship friday", style: "fix" }),
    200,
    RewriteDraftResponse,
  );

  expect(answered).toEqual({ text: "We ship on Friday." });
  expect(await rewritesCounted("agora.room.draft_rewrite.count")).toEqual([
    {
      meter: "@agora/telemetry",
      unit: "{rewrite}",
      description: "Drafts rewritten by the workspace's model, by outcome",
      points: [{ attributes: { "agora.room.draft_rewrite.outcome": "rewritten" }, value: 1 }],
    },
  ]);
});

// fails if: a person of another workspace learns the Room exists, an Owner who only reads it is not told to join, or an
// archived Room's draft is rewritten
it("another workspace gets not found, a reader is told to join, and an archived Room is refused", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await generalOf(app, deps, ada, "Acme");
  const globex = await generalOf(app, deps, linus, "Globex");
  const owner = await signIn(deps, "google", cy);
  await joinWorkspace(deps, owner, fromPublicId("workspace", acme.workspaceId) ?? "", "owner");
  const created = await expectJson(
    await postJson(app, acme.session, "/rooms", { name: "Launch" }),
    201,
    RoomCreatedResponse,
  );
  const archived = await expectJson(
    await postJson(app, acme.session, "/rooms", { name: "Old" }),
    201,
    RoomCreatedResponse,
  );
  await expectJson(
    await postJson(app, acme.session, `/rooms/${archived.id}/archive`, { eventId: eventId() }),
    201,
    RoomEvent,
  );
  const draft = { text: "a draft", style: "fix" };

  const outsider = await expectJson(await rewrite(app, globex.session, created.id, draft), 404, Problem);
  const reader = await expectJson(await rewrite(app, owner, created.id, draft), 403, Problem);
  const old = await expectJson(await rewrite(app, acme.session, archived.id, draft), 409, Problem);

  expect([outsider.code, reader.code, reader.title, reader.detail, old.code]).toEqual([
    "not_found",
    "forbidden",
    "Forbidden",
    "Join the Room to write in it.",
    "room_archived",
  ]);
});

// fails if: the eleventh rewrite of a minute passes, or is not told when to ask again
it("the eleventh rewrite of a minute is refused, saying when to ask again", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await generalOf(app, deps, ada, "Acme");
  for (let index = 0; index < 10; index++) deps.draftModel.willReply("Done.");
  for (let index = 0; index < 10; index++) await rewrite(app, session, roomId, { text: "a draft", style: "fix" });

  const answered = await rewrite(app, session, roomId, { text: "a draft", style: "fix" });
  const refused = await expectJson(answered, 429, Problem);

  expect([refused.code, refused.title, refused.detail]).toEqual([
    "rate_limited",
    "Too many rewrites",
    "Wait a minute before asking for another rewrite.",
  ]);
  expect(Number(answered.headers.get("retry-after"))).toBeGreaterThan(0);
});

// fails if: a rewrite that did not come is answered as one, without what to do, or as a limit to wait out
it("a rewrite the model did not give is unavailable, with what to do", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await generalOf(app, deps, ada, "Acme");
  deps.draftModel.willFail(500, true);

  const answered = await rewrite(app, session, roomId, { text: "a draft", style: "fix" });
  const refused = await expectJson(answered, 503, Problem);

  expect([refused.code, refused.title, refused.detail]).toEqual([
    "draft_rewrite_unavailable",
    "Rewrite unavailable",
    "The draft could not be rewritten now. Try again in a moment.",
  ]);
  // Only the limit says when to ask again: a refusal of another kind does not.
  expect(answered.headers.get("retry-after")).toBeNull();
});

// fails if: an empty draft or an unknown style reaches the model
it.each([
  [{ text: "  ", style: "fix" }, "text: Write something to rewrite."],
  [{ text: "a draft", style: "poem" }, undefined],
])("%j is refused before the model", async (body, detail) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await generalOf(app, deps, ada, "Acme");

  const refused = await expectJson(await rewrite(app, session, roomId, body), 400, Problem);

  expect(refused.code).toBe("validation_failed");
  if (detail !== undefined) expect(refused.detail).toBe(detail);
  expect(deps.draftRewriter.requests).toEqual([]);
});

// fails if: a body far past the longest draft is read whole before it is refused, or the longest draft is refused
it("a body past the longest draft is refused as too large, and the longest draft is not", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await generalOf(app, deps, ada, "Acme");
  deps.draftModel.willReply("Done.");

  const longest = await rewrite(app, session, roomId, { text: "語".repeat(20_000), style: "fix" });
  const refused = await expectJson(
    await rewrite(app, session, roomId, { text: "a".repeat(200_000), style: "fix" }),
    413,
    Problem,
  );

  expect(longest.status).toBe(200);
  expect([refused.code, refused.detail]).toEqual(["payload_too_large", "text: Shorten the message to rewrite it."]);
  expect(deps.draftRewriter.requests).toHaveLength(1);
});

// fails if: a workspace out of credits with the billing switch on still has a draft rewritten, or is told something else
it("out of credits with the switch on, a rewrite is refused with out_of_credits and the model is not asked", async () => {
  const deps = makeTestDeps({ billing: { enforcement: "on", runReserveMillicredits: 5_000 } });
  const app = createApp(deps);
  const { session, roomId, workspaceId } = await generalOf(app, deps, ada, "Acme");
  await outOfCredits(deps, workspaceId);

  const refused = await expectJson(
    await rewrite(app, session, roomId, { text: "we ship friday", style: "fix" }),
    402,
    Problem,
  );

  expect(refused.code).toBe("out_of_credits");
  expect(deps.draftModel.calls).toEqual([]);
});

// fails if: a Room the person cannot see answers out_of_credits, which tells it exists, rather than 404 (#1338)
it("out of credits, a Room of another workspace still answers 404", async () => {
  const deps = makeTestDeps({ billing: { enforcement: "on", runReserveMillicredits: 5_000 } });
  const app = createApp(deps);
  const { session, workspaceId } = await generalOf(app, deps, ada, "Acme");
  const other = await generalOf(app, deps, linus, "Globex");
  await outOfCredits(deps, workspaceId);

  const refused = await expectJson(
    await rewrite(app, session, other.roomId, { text: "we ship friday", style: "fix" }),
    404,
    Problem,
  );

  expect(refused.code).toBe("not_found");
});
