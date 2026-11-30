import {
  AgentResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RealtimeAttention,
  RealtimeMentioned,
  RealtimeTyping,
  RetryRunResponse,
  RoomCreatedResponse,
  RoomEvent,
  RoomEventsResponse,
  RunsNeedingAttentionResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import {
  beginGeneration,
  changeRunState,
  endAgentStep,
  endRunWithoutReply,
  endStoppedRun,
  generateRunReply,
  postRunReply,
  startAgentStep,
} from "@agora/domain";
import { collectionInRoom, joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";
import { openSse } from "../testing/read-sse.ts";
import { stream } from "../testing/realtime-scenario.ts";

// #18: a message of a person that mentions an agent of the Room asks it for a run, through the route the web uses.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${counter.toString().padStart(12, "0")}`;
};

const post = (app: App, session: Headers, path: string, body: object) =>
  app.request(path, { method: "POST", headers: json(session), body: JSON.stringify(body) });

/** Ada's Room "Launch" in Acme with Atlas in it, and Bea in the workspace but not in the Room. */
async function scenario(app: App, deps: TestDeps) {
  const session = await signIn(deps, "google", ada);
  const workspace = await expectJson(await post(app, session, "/workspaces", { name: "Acme" }), 201, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  const roomId = (await expectJson(await post(app, session, "/rooms", { name: "Launch" }), 201, RoomCreatedResponse))
    .id;
  const atlas = await expectJson(
    await post(app, session, "/agents", {
      name: "Atlas",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
      // #1409: without Collections; left out, the API gives it the Company.
      collectionIds: [],
    }),
    201,
    AgentResponse,
  );
  expect(
    (await post(app, session, `/rooms/${roomId}/agents`, { eventId: nextEventId(), agentId: atlas.id })).status,
  ).toBe(201);
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, fromPublicId("workspace", workspace.id) ?? "", "member");
  return { ada: { session, userId: me.user.id }, beaSession, roomId, atlasId: atlas.id, workspaceId: workspace.id };
}

const mentioningAgent = (name: string, agentId: string) => ({
  eventId: nextEventId(),
  text: `@${name} sum it up`,
  mentions: [{ type: "agent", id: agentId }],
  mentionSpans: [{ start: 0, end: name.length + 1, type: "agent", id: agentId }],
});

const mentioningAtlas = (atlasId: string) => mentioningAgent("Atlas", atlasId);

// fails if: the route posts the message without asking the agent for its run, or launches it with public ids
it("a message mentioning an agent of the Room answers 201, writes the run queued and launches it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId, workspaceId } = await scenario(app, deps);

  const message = await expectJson(
    await post(app, owner.session, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId)),
    201,
    RoomEvent,
  );

  const { events } = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: owner.session }),
    200,
    RoomEventsResponse,
  );
  const queued = events.at(-1);
  expect(queued).toMatchObject({
    type: "run.state_changed",
    author: { type: "system" },
    payload: { agentId: atlasId, status: "queued", triggerSeq: message.seq },
  });
  const runId = queued?.type === "run.state_changed" ? queued.payload.runId : "";
  expect(deps.runLauncher.launched).toEqual([
    {
      runId: fromPublicId("run", runId),
      roomId: fromPublicId("room", roomId),
      agentId: fromPublicId("agent", atlasId),
      workspaceId: fromPublicId("workspace", workspaceId),
      requestedBy: fromPublicId("user", owner.userId),
      role: "owner",
    },
  ]);
});

// fails if: a person who is not an active member of the Room gets an agent to work there
it("a person who is not a member of the Room gets 404, and no run is written or launched", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, beaSession, roomId, atlasId } = await scenario(app, deps);

  const res = await post(app, beaSession, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId));

  expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
  const { events } = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: owner.session }),
    200,
    RoomEventsResponse,
  );
  expect(events.map((event) => event.type)).toEqual(["agent.added"]);
  expect(deps.runLauncher.launched).toEqual([]);
});

// fails if: Temporal out of reach makes a message already stored answer 500 (orchestrator's decision on #19: the run
// stays queued for the worker's sweep, ADR-0034), or the resend no longer launches the run
it("with Temporal out of reach the stored message answers 201, and the resend launches the run", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId } = await scenario(app, deps);
  const body = mentioningAtlas(atlasId);
  deps.runLauncher.failNext(new Error("Temporal is out of reach"));

  const first = await post(app, owner.session, `/rooms/${roomId}/messages`, body);
  const resent = await post(app, owner.session, `/rooms/${roomId}/messages`, body);

  expect(first.status).toBe(201);
  expect(resent.status).toBe(200);
  expect(deps.runLauncher.launched).toHaveLength(1);
});

// fails if: the reply of an agent's run (#19) does not reach the web as a message of the agent pointing at the request,
// or breaks the read of the log
it("the reply of a run reads in the log as a message of the agent with the seq of the request", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId } = await scenario(app, deps);
  const asked = await expectJson(
    await post(app, owner.session, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId)),
    201,
    RoomEvent,
  );
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  await postRunReply(deps, auth, { runId: launched.runId, text: "Friday." });

  const { events } = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: owner.session }),
    200,
    RoomEventsResponse,
  );

  const reply = events.find((event) => event.type === "message.posted" && event.author.type === "agent");
  expect(reply).toMatchObject({
    author: { type: "agent", id: atlasId },
    payload: { text: "Friday.", replyToSeq: asked.seq },
  });
  expect(events.at(-1)).toMatchObject({ type: "run.state_changed", payload: { status: "done" } });
});

// fails if: the reply does not say the version of the agent that wrote it, or says the agent's current one after an
// edit (#435)
it("the reply of a run says the version of the agent that wrote it, also once the agent is edited", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId } = await scenario(app, deps);
  await post(app, owner.session, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId));
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  await postRunReply(deps, auth, { runId: launched.runId, text: "Friday." });
  const edited = await app.request(`/agents/${atlasId}`, {
    method: "PUT",
    headers: json(owner.session),
    body: JSON.stringify({ name: "Atlas", description: "", instructions: "Be briefer.", model: "test-small" }),
  });
  expect(await expectJson(edited, 200, AgentResponse)).toMatchObject({ version: 2 });

  const { events } = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: owner.session }),
    200,
    RoomEventsResponse,
  );

  const reply = events.find((event) => event.type === "message.posted" && event.author.type === "agent");
  expect(reply?.type === "message.posted" && reply.payload.agentVersion).toBe(1);
});

// fails if: the citations of a run's reply (#250) do not reach the web, or reach it with the ids as the database keeps
// them instead of as the API names them
it("the reply of a run reads in the log with its citations, in the ids of the API", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId } = await scenario(app, deps);
  await post(app, owner.session, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId));
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  const dataSourceId = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
  const fileId = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2";
  // The gate posts only citations the Room's slices cover (#308): a Collection of the whole data source.
  await collectionInRoom(deps, auth, launched.roomId, {
    name: "Acme",
    source: { name: "Acme Notion", kind: "notion", id: dataSourceId },
    documents: [],
  });
  await postRunReply(deps, auth, {
    runId: launched.runId,
    text: "Friday :cite[k3x] :cite[m7q].",
    sources: [
      {
        ref: "k3x",
        sourceKind: "notion",
        title: "Launch plan",
        sourceUrl: "https://www.notion.so/acme/launch-plan",
        fileId: null,
        snippet: "We ship on Friday.",
        documentId: "page-launch-plan",
        dataSourceId,
      },
      {
        ref: "m7q",
        sourceKind: "file",
        title: "memo.md",
        sourceUrl: null,
        fileId,
        snippet: "The review is on Thursday.",
        documentId: `file_${fileId}`,
        dataSourceId,
      },
    ],
  });

  const { events } = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: owner.session }),
    200,
    RoomEventsResponse,
  );

  const reply = events.find((event) => event.type === "message.posted" && event.author.type === "agent");
  expect(reply?.payload).toEqual({
    text: "Friday :cite[1] :cite[2].",
    replyToSeq: 2,
    agentVersion: 1,
    citations: [
      {
        number: 1,
        sourceKind: "notion",
        title: "Launch plan",
        sourceUrl: "https://www.notion.so/acme/launch-plan",
        snippet: "We ship on Friday.",
        documentId: "page-launch-plan",
        dataSourceId: `datasource_${dataSourceId}`,
      },
      {
        number: 2,
        sourceKind: "file",
        title: "memo.md",
        fileId: `file_${fileId}`,
        snippet: "The review is on Thursday.",
        documentId: `file_${fileId}`,
        dataSourceId: `datasource_${dataSourceId}`,
      },
    ],
  });
});

// fails if: the members' stream does not say that the agent writes while its run works, or names it by an id that is
// not an agent's, or a partial reply travels on it
it("while a run works the Room's stream says the agent writes, by its agent id, and then delivers the reply whole", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId } = await scenario(app, deps);
  await post(app, owner.session, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId));
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  const sse = openSse(await stream(app, owner.session, `room=${roomId}`));
  await sse.events(1);

  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  const working = await sse.events(3);
  await postRunReply(deps, auth, { runId: launched.runId, text: "Friday." });
  // #388 and #417: mention and working attention add frames; #522: so may the check of the reply, on the typing line.
  // They may arrive in any order: read until the line is empty and the others came.
  const posted: typeof working = [];
  const others = () => posted.filter((frame) => frame.event !== "room.typing").length;
  while (
    others() < 4 ||
    posted.findLast((frame) => frame.event === "room.typing")?.data !== `{"roomId":"${roomId}","typing":[]}`
  ) {
    posted.push(...(await sse.events(1)));
  }

  expect(
    posted
      .map((frame) => frame.event)
      .filter((event) => event !== "room.typing")
      .sort(),
  ).toEqual(["room.attention", "room.event", "room.event", "room.mentioned"]);
  const typing = (frames: typeof working) =>
    frames
      .filter((frame) => frame.event === "room.typing")
      .map((frame) => RealtimeTyping.parse(JSON.parse(frame.data ?? "")));
  expect(typing(working)).toEqual([{ roomId, typing: [{ type: "agent", id: atlasId }] }]);
  // The reply checked, then no one writing.
  expect(typing(posted).at(-1)).toEqual({ roomId, typing: [] });
  expect(
    typing(posted)
      .slice(0, -1)
      .filter(
        (frame) =>
          JSON.stringify(frame.typing) !== JSON.stringify([{ type: "agent", id: atlasId }]) &&
          frame.typing[0]?.type === "agent" &&
          frame.typing[0].step?.kind !== "checking_reply",
      ),
  ).toEqual([]);
  const attention = (frames: typeof working) =>
    frames
      .filter((frame) => frame.event === "room.attention")
      .map((frame) => RealtimeAttention.parse(JSON.parse(frame.data ?? "")));
  expect(attention(working)).toEqual([{ roomId, kind: "working" }]);
  expect(attention(posted)).toEqual([{ roomId, kind: "working" }]);
  expect(
    posted
      .filter((frame) => frame.event === "room.mentioned")
      .map((frame) => RealtimeMentioned.parse(JSON.parse(frame.data ?? ""))),
  ).toEqual([{ roomId }]);
  const replies = posted
    .filter((frame) => frame.event === "room.event")
    .map((frame) => JSON.parse(frame.data ?? "").event)
    .filter((event) => event.type === "message.posted");
  expect(replies).toEqual([expect.objectContaining({ payload: expect.objectContaining({ text: "Friday." }) })]);
  await sse.close();
});

// fails if: the stream does not say the agent searches the Library while its run does, with how long it has been
// searching, or keeps saying it once the search ended (#320)
it("while the run searches the Library the stream says so on the agent, with the time since it started", async () => {
  const deps = makeTestDeps({ clock: { now: () => new Date("2026-01-01T00:00:18.000Z") } });
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId } = await scenario(app, deps);
  await post(app, owner.session, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId));
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  const sse = openSse(await stream(app, owner.session, `room=${roomId}`));
  await sse.events(2);
  const step = {
    roomId: fromPublicId("room", roomId) ?? "",
    agentId: fromPublicId("agent", atlasId) ?? "",
    runId: launched.runId,
    step: "searching_library" as const,
    startedAtMs: Date.parse("2026-01-01T00:00:00.000Z"),
  };

  await startAgentStep(deps, step);
  const [searching] = await sse.events(1);
  await endAgentStep(deps, step);
  const [writing] = await sse.events(1);

  const typing = (frame: typeof searching) => RealtimeTyping.parse(JSON.parse(frame?.data ?? ""));
  expect(typing(searching)).toEqual({
    roomId,
    typing: [{ type: "agent", id: atlasId, step: { kind: "searching_library", elapsedMs: 18_000 } }],
  });
  expect(typing(writing)).toEqual({ roomId, typing: [{ type: "agent", id: atlasId }] });
  await sse.close();
});

// fails if: anything the stream sends before the agent's reply enters carries a piece of the reply, while the run
// thinks, writes and has its reply checked (#522, ADR-0035)
it("nothing the stream sends before the agent's reply carries any of it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId } = await scenario(app, deps);
  await post(app, owner.session, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId));
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  const sse = openSse(await stream(app, owner.session, `room=${roomId}`));
  await sse.events(1);
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  const begun = await beginGeneration(deps, auth, { runId: launched.runId });
  if (!begun.ok) throw new Error(begun.error.code);
  const reply = "Zqcanary the launch moves to Friday";
  const firstToken = Promise.withResolvers<void>();
  const end = Promise.withResolvers<void>();
  // A model that thinks until the first token, then writes the reply, as the provider's timing says.
  const usage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    costUsd: 0,
  };
  const agentRuntime = {
    async reply(input: { onModelTiming?: ((event: "request" | "token" | "end") => void) | undefined }) {
      input.onModelTiming?.("request");
      await firstToken.promise;
      input.onModelTiming?.("token");
      await end.promise;
      input.onModelTiming?.("end");
      return { kind: "finished" as const, text: reply, usage };
    },
    readsImages: () => false,
    contextWindow: () => undefined,
  };

  const generating = generateRunReply({ ...deps, agentRuntime }, auth, {
    runId: launched.runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });
  const before: string[] = [];
  /** Reads the stream until a frame says `seen`, keeping every frame read. */
  const readUntil = async (seen: (frame: string) => boolean) => {
    for (;;) {
      const read = JSON.stringify((await sse.events(1))[0]);
      before.push(read);
      if (seen(read)) return;
    }
  };
  await readUntil((frame) => frame.includes('\\"kind\\":\\"waiting_for_model\\"'));
  firstToken.resolve();
  await readUntil((frame) => frame.includes('\\"kind\\":\\"writing\\"'));
  end.resolve();
  const generated = await generating;
  if (!generated.ok || generated.value.kind !== "finished") throw new Error("nothing was generated");
  await postRunReply(deps, auth, { runId: launched.runId, text: generated.value.text });
  await readUntil((frame) => frame.includes("message.posted") && frame.includes("agent_"));
  await sse.close();

  // Everything before the reply's own event: the steps, the run's states, and nothing of the reply.
  expect(before.slice(0, -1).filter((frame) => /zqcanary|launch moves|friday/i.test(frame))).toEqual([]);
  expect(before.at(-1)).toMatch(/Zqcanary the launch moves to Friday/);
});

// fails if: the stream does not say the agent waits for another run, naming that run's agent by its public id, with
// how long it has been waiting (#385)
it("while the run waits for another run the stream says so on the agent, naming the agent it waits for", async () => {
  const deps = makeTestDeps({ clock: { now: () => new Date("2026-01-01T00:00:18.000Z") } });
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId } = await scenario(app, deps);
  await post(app, owner.session, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId));
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  const sse = openSse(await stream(app, owner.session, `room=${roomId}`));
  await sse.events(2);
  const analista = "0199e5c2-7f3a-7b4c-8d5e-0000000000b1";
  const step = {
    roomId: fromPublicId("room", roomId) ?? "",
    agentId: fromPublicId("agent", atlasId) ?? "",
    runId: launched.runId,
    step: "waiting_for_run" as const,
    agentWaitedFor: analista,
    startedAtMs: Date.parse("2026-01-01T00:00:00.000Z"),
  };

  await startAgentStep(deps, step);
  const [waiting] = await sse.events(1);

  expect(RealtimeTyping.parse(JSON.parse(waiting?.data ?? ""))).toEqual({
    roomId,
    typing: [
      {
        type: "agent",
        id: atlasId,
        step: { kind: "waiting_for_run", agentId: `agent_${analista}`, elapsedMs: 18_000 },
      },
    ],
  });
  await sse.close();
});

// fails if: a run that stopped at a limit or failed breaks the read of the log, reaches the web without who asked for
// it by their public id (#20), a failed one with why it failed, which stays out of the Room, or one stopped at a limit
// without which, whose sentence the Room shows (#233)
it.each([
  { outcome: "step_limit", status: "limit_reached", said: { reason: "step_limit" } },
  { outcome: "model_unavailable", status: "failed", said: {} },
] as const)(
  "a run that ended with $outcome reads in the log as $status, with who asked, and only the limit it stopped at",
  async ({ outcome, status, said }) => {
    const deps = makeTestDeps();
    const app = createApp(deps);
    const { ada: owner, roomId, atlasId } = await scenario(app, deps);
    const asked = await expectJson(
      await post(app, owner.session, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId)),
      201,
      RoomEvent,
    );
    const [launched] = deps.runLauncher.launched;
    if (!launched) throw new Error("no run was launched");
    const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
    await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
    await endRunWithoutReply(deps, auth, { runId: launched.runId, outcome });

    const { events } = await expectJson(
      await app.request(`/rooms/${roomId}/events`, { headers: owner.session }),
      200,
      RoomEventsResponse,
    );

    expect(events.filter((event) => event.type === "message.posted" && event.author.type === "agent")).toEqual([]);
    expect(events.at(-1)).toEqual(
      expect.objectContaining({
        type: "run.state_changed",
        author: { type: "system" },
        // #233: why it failed stays in the run's record, never in the Room.
        payload: {
          runId: expect.any(String),
          agentId: atlasId,
          status,
          requestedBy: owner.userId,
          triggerSeq: asked.seq,
          ...said,
        },
      }),
    );
  },
);

/** Ada asked Atlas in her Room, and the run ended with `outcome`; Bea is a member of the Room who did not ask. */
async function adaRunEnded(
  app: App,
  deps: TestDeps,
  outcome: "model_refused" | "agent_not_in_room" | "cost_limit",
  modelFailureReason?: "oauth_auth",
) {
  const room = await scenario(app, deps);
  const asked = await expectJson(
    await post(app, room.ada.session, `/rooms/${room.roomId}/messages`, mentioningAtlas(room.atlasId)),
    201,
    RoomEvent,
  );
  const me = await expectJson(await app.request("/me", { headers: room.beaSession }), 200, MeResponse);
  const added = await post(app, room.ada.session, `/rooms/${room.roomId}/members`, {
    eventId: nextEventId(),
    userId: me.user.id,
  });
  expect(added.status).toBe(201);
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  await endRunWithoutReply(deps, auth, { runId: launched.runId, outcome, modelFailureReason });
  return { ...room, runId: `run_${launched.runId}`, triggerSeq: asked.seq };
}

const dismiss = (app: App, session: Headers, roomId: string, runId: string, eventId = nextEventId()) =>
  post(app, session, `/rooms/${roomId}/runs/${runId}/dismiss`, { eventId });

const attentionOf = async (app: App, session: Headers, roomId: string) =>
  (
    await expectJson(
      await app.request(`/rooms/${roomId}/runs/attention`, { headers: session }),
      200,
      RunsNeedingAttentionResponse,
    )
  ).runs;

// fails if: whoever opens the Room does not get, for a run that stopped at a limit, which limit, whose sentence the
// Room shows under "couldn't respond" (#233)
it("whoever opens the Room gets the run that stopped at its limit of cost, with that limit", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, beaSession, roomId, atlasId, runId, triggerSeq } = await adaRunEnded(app, deps, "cost_limit");

  const listed = await attentionOf(app, beaSession, roomId);

  expect(listed).toEqual([
    {
      runId,
      agentId: atlasId,
      triggerSeq,
      status: "limit_reached",
      reason: "cost_limit",
      requestedBy: owner.userId,
      canDismiss: false,
      canRetry: false,
      canSeeRun: false,
      canEditAgent: false,
    },
  ]);
});

// fails if: a run that failed because Agora could not authenticate with the model's provider reaches the Room, live or
// when it opens, without saying so, and its line blames the model (#1157); or with the runtime's code
it("whoever opens the Room gets the run Agora could not authenticate for with provider_auth, in the list and the log", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const room = await adaRunEnded(app, deps, "model_refused", "oauth_auth");

  const listed = await attentionOf(app, room.beaSession, room.roomId);
  const { events } = await expectJson(
    await app.request(`/rooms/${room.roomId}/events`, { headers: room.beaSession }),
    200,
    RoomEventsResponse,
  );

  expect(listed).toEqual([
    {
      runId: room.runId,
      agentId: room.atlasId,
      triggerSeq: room.triggerSeq,
      status: "failed",
      cause: "provider_auth",
      requestedBy: room.ada.userId,
      canDismiss: false,
      canRetry: false,
      canSeeRun: false,
      canEditAgent: false,
    },
  ]);
  expect(events.at(-1)?.payload).toEqual({
    runId: room.runId,
    agentId: room.atlasId,
    triggerSeq: room.triggerSeq,
    status: "failed",
    cause: "provider_auth",
    requestedBy: room.ada.userId,
  });
});

// fails if: whoever opens the Room does not get the run that failed with who asked, by public ids (and not why,
// #233), or who asked cannot dismiss it, or it stays listed, or a resend of the same dismissal fails (#20)
it("who asked dismisses a run that failed: 204, the log records it once, and it is no longer listed", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, beaSession, roomId, atlasId, runId, triggerSeq } = await adaRunEnded(app, deps, "model_refused");
  const listed = await attentionOf(app, beaSession, roomId);
  const eventId = nextEventId();

  const first = await dismiss(app, owner.session, roomId, runId, eventId);
  const resent = await dismiss(app, owner.session, roomId, runId, eventId);

  expect(listed).toEqual([
    {
      runId,
      agentId: atlasId,
      triggerSeq,
      status: "failed",
      requestedBy: owner.userId,
      canDismiss: false,
      canRetry: false,
      canSeeRun: false,
      canEditAgent: false,
    },
  ]);
  expect(first.status).toBe(204);
  expect(resent.status).toBe(204);
  expect(await attentionOf(app, beaSession, roomId)).toEqual([]);
  const { events } = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: owner.session }),
    200,
    RoomEventsResponse,
  );
  expect(events.filter((event) => event.type === "run.dismissed")).toEqual([
    expect.objectContaining({ author: { type: "user", id: owner.userId }, payload: { runId, agentId: atlasId } }),
  ]);
});

// fails if: a member who did not ask and is not an admin dismisses the line for everyone, or a person outside the
// Room learns the run exists
it("a member who did not ask gets 403, and a person outside the Room 404, for the line and for the list", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, beaSession, roomId, runId } = await adaRunEnded(app, deps, "model_refused");
  const linus = await signIn(deps, "google", { subject: "google-linus", email: "linus@globex.test", name: "Linus" });
  await post(app, linus, "/workspaces", { name: "Globex" });

  const byMember = await dismiss(app, beaSession, roomId, runId);
  const byOutsider = await dismiss(app, linus, roomId, runId);
  const listByOutsider = await app.request(`/rooms/${roomId}/runs/attention`, { headers: linus });

  expect((await expectJson(byMember, 403, Problem)).code).toBe("forbidden");
  expect((await expectJson(byOutsider, 404, Problem)).code).toBe("not_found");
  expect((await expectJson(listByOutsider, 404, Problem)).code).toBe("not_found");
  expect(await attentionOf(app, owner.session, roomId)).toHaveLength(1);
});

// fails if: the list does not say, to each reader, whether they may dismiss and try again each line as the policy
// decides it (#632): who asked and the Room's admins may, another member may not, another workspace does not see it
it("each line says whether the reader may dismiss it and try it again: who asked and admins yes, other members no", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: admin, beaSession, roomId, atlasId, runId: adaRun } = await adaRunEnded(app, deps, "model_refused");
  expect((await post(app, beaSession, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId))).status).toBe(201);
  const launched = deps.runLauncher.launched.at(-1);
  if (!launched) throw new Error("Bea's run was not launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  await endRunWithoutReply(deps, auth, { runId: launched.runId, outcome: "model_refused" });
  const beaRun = `run_${launched.runId}`;
  const linus = await signIn(deps, "google", { subject: "google-linus", email: "linus@globex.test", name: "Linus" });
  await post(app, linus, "/workspaces", { name: "Globex" });

  const byAdmin = await attentionOf(app, admin.session, roomId);
  const byMember = await attentionOf(app, beaSession, roomId);
  const byOutsider = await app.request(`/rooms/${roomId}/runs/attention`, { headers: linus });

  // Both runs are asked for in the same millisecond of the test clock, so their order is not the point here.
  const actionsOf = (runs: RunsNeedingAttentionResponse["runs"]) =>
    Object.fromEntries(runs.map(({ runId, canDismiss, canRetry }) => [runId, { canDismiss, canRetry }]));
  expect(actionsOf(byAdmin)).toEqual({
    [adaRun]: { canDismiss: true, canRetry: true },
    [beaRun]: { canDismiss: true, canRetry: true },
  });
  expect(actionsOf(byMember)).toEqual({
    [adaRun]: { canDismiss: false, canRetry: false },
    [beaRun]: { canDismiss: true, canRetry: true },
  });
  expect((await expectJson(byOutsider, 404, Problem)).code).toBe("not_found");
});

// fails if: the line of a failure does not say, to each reader, whether they may open its run in Runs (Owners) and edit
// its agent (who manages it), as the policy decides it (#648)
it("each line says whether the reader sees its run in Runs and may edit its agent: the Owner both, a member neither, the agent's creator only the agent", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, beaSession, roomId, runId: atlasRun } = await adaRunEnded(app, deps, "model_refused");
  const bea = await expectJson(await app.request("/me", { headers: beaSession }), 200, MeResponse);
  const allowed = await app.request(`/members/${bea.user.id}/agent-permission`, {
    method: "PUT",
    headers: json(owner.session),
    body: JSON.stringify({ allowed: true }),
  });
  expect(allowed.status).toBe(200);
  const iris = await expectJson(
    await post(app, beaSession, "/agents", {
      name: "Iris",
      description: "",
      instructions: "Be kind.",
      model: "test-small",
    }),
    201,
    AgentResponse,
  );
  expect(
    (await post(app, owner.session, `/rooms/${roomId}/agents`, { eventId: nextEventId(), agentId: iris.id })).status,
  ).toBe(201);
  expect((await post(app, beaSession, `/rooms/${roomId}/messages`, mentioningAgent("Iris", iris.id))).status).toBe(201);
  const launched = deps.runLauncher.launched.at(-1);
  if (!launched) throw new Error("Bea's run was not launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  await endRunWithoutReply(deps, auth, { runId: launched.runId, outcome: "model_refused" });
  const irisRun = `run_${launched.runId}`;

  const linksOf = (runs: RunsNeedingAttentionResponse["runs"]) =>
    Object.fromEntries(runs.map(({ runId, canSeeRun, canEditAgent }) => [runId, { canSeeRun, canEditAgent }]));
  expect(linksOf(await attentionOf(app, owner.session, roomId))).toEqual({
    [atlasRun]: { canSeeRun: true, canEditAgent: true },
    [irisRun]: { canSeeRun: true, canEditAgent: true },
  });
  expect(linksOf(await attentionOf(app, beaSession, roomId))).toEqual({
    [atlasRun]: { canSeeRun: false, canEditAgent: false },
    [irisRun]: { canSeeRun: false, canEditAgent: true },
  });
});

// fails if: a run that ended done can be dismissed, which would write a line nobody saw
it("a run that ended done answers 409 run_not_dismissable", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, runId } = await adaRunEnded(app, deps, "agent_not_in_room");

  const res = await dismiss(app, owner.session, roomId, runId);

  expect((await expectJson(res, 409, Problem)).code).toBe("run_not_dismissable");
});

const retry = (app: App, session: Headers, roomId: string, runId: string) =>
  app.request(`/rooms/${roomId}/runs/${runId}/retry`, { method: "POST", headers: session });

// fails if: "Try again" does not launch a new run for the same message that keeps the run it repeats, the line stays
// listed, or a second click launches another run instead of answering the first one's (#233)
it("who asked tries again: 201 with the new run, launched once for the same message; a second click answers 200", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId, runId, triggerSeq } = await adaRunEnded(app, deps, "model_refused");
  deps.runLauncher.launched.length = 0;

  const first = await expectJson(await retry(app, owner.session, roomId, runId), 201, RetryRunResponse);
  const second = await expectJson(await retry(app, owner.session, roomId, runId), 200, RetryRunResponse);

  expect(second).toEqual(first);
  expect(first.runId).not.toBe(runId);
  expect(deps.runLauncher.launched).toEqual([
    expect.objectContaining({ runId: fromPublicId("run", first.runId), retryOf: fromPublicId("run", runId) }),
    expect.objectContaining({ runId: fromPublicId("run", first.runId), retryOf: fromPublicId("run", runId) }),
  ]);
  expect(await attentionOf(app, owner.session, roomId)).toEqual([]);
  const { events } = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: owner.session }),
    200,
    RoomEventsResponse,
  );
  expect(events.at(-1)).toMatchObject({
    type: "run.state_changed",
    author: { type: "system" },
    payload: { runId: first.runId, agentId: atlasId, status: "queued", triggerSeq, retryOf: runId },
  });
});

// fails if: two clicks at once launch two runs (#233)
it("five simultaneous clicks answer the same new run, and one of them 201", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, runId } = await adaRunEnded(app, deps, "model_refused");

  const responses = await Promise.all(Array.from({ length: 5 }, () => retry(app, owner.session, roomId, runId)));

  expect(responses.map((res) => res.status).sort()).toEqual([200, 200, 200, 200, 201]);
  const ids = await Promise.all(responses.map(async (res) => RetryRunResponse.parse(await res.json()).runId));
  expect(new Set(ids).size).toBe(1);
});

// fails if: a member who did not ask and is not an admin launches the run again, or a person of another workspace
// learns that the Room or the run exists (#233: 403 for who sees the Room, 404 for who does not)
it("a member who did not ask gets 403, and a person of another workspace 404, and nothing is launched", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, beaSession, roomId, runId } = await adaRunEnded(app, deps, "model_refused");
  const linus = await signIn(deps, "google", { subject: "google-linus", email: "linus@globex.test", name: "Linus" });
  await post(app, linus, "/workspaces", { name: "Globex" });
  deps.runLauncher.launched.length = 0;

  const byMember = await retry(app, beaSession, roomId, runId);
  const byOutsider = await retry(app, linus, roomId, runId);

  expect((await expectJson(byMember, 403, Problem)).code).toBe("forbidden");
  expect((await expectJson(byOutsider, 404, Problem)).code).toBe("not_found");
  expect(deps.runLauncher.launched).toEqual([]);
  expect(await attentionOf(app, owner.session, roomId)).toHaveLength(1);
});

// fails if: a run that ended done, which has no line, is launched again
it("a run that ended done answers 409 run_not_retryable", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, runId } = await adaRunEnded(app, deps, "agent_not_in_room");

  const res = await retry(app, owner.session, roomId, runId);

  expect((await expectJson(res, 409, Problem)).code).toBe("run_not_retryable");
});

// fails if: a run Bea stopped offers no Try again to who asked, or Try again is refused, or who stopped it without
// having asked launches it again; or it is not the same rule as a failed run's (#1158, ADR-0071 amended)
it("a run a member stopped is listed for Try again to who asked, who gets 201; the member who stopped it 403", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const room = await scenario(app, deps);
  const { ada: owner, beaSession, roomId, atlasId } = room;
  const asked = await expectJson(
    await post(app, owner.session, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId)),
    201,
    RoomEvent,
  );
  const bea = await expectJson(await app.request("/me", { headers: beaSession }), 200, MeResponse);
  expect(
    (await post(app, owner.session, `/rooms/${roomId}/members`, { eventId: nextEventId(), userId: bea.user.id }))
      .status,
  ).toBe(201);
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  const runId = `run_${launched.runId}`;
  expect((await post(app, beaSession, `/rooms/${roomId}/runs/${runId}/stop`, { eventId: nextEventId() })).status).toBe(
    202,
  );
  await endStoppedRun(deps, auth, { runId: launched.runId });
  deps.runLauncher.launched.length = 0;

  const listed = await attentionOf(app, owner.session, roomId);
  const byBea = await retry(app, beaSession, roomId, runId);
  const byAda = await expectJson(await retry(app, owner.session, roomId, runId), 201, RetryRunResponse);

  expect(listed).toEqual([
    {
      runId,
      agentId: atlasId,
      triggerSeq: asked.seq,
      status: "cancelled",
      reason: "stopped",
      requestedBy: owner.userId,
      canDismiss: false,
      canRetry: true,
      canSeeRun: false,
      canEditAgent: false,
    },
  ]);
  expect((await expectJson(byBea, 403, Problem)).code).toBe("forbidden");
  expect(deps.runLauncher.launched).toEqual([
    expect.objectContaining({ runId: fromPublicId("run", byAda.runId), retryOf: launched.runId }),
  ]);
  expect(await attentionOf(app, owner.session, roomId)).toEqual([]);
});
