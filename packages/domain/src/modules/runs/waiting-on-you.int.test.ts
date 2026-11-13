import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { askApproval, giveAtlasTools, linearTool, toolServerFor } from "../../testing/tools.ts";
import { markActiveInApp, subscribeToPush } from "../notifications/index.ts";
import { createRoom, listRooms, markRoomRead, postMessage } from "../rooms/index.ts";
import { decideApproval } from "./decide-approval.ts";
import { listWaitingOnYou } from "./waiting-on-you.ts";

// ADR-0126: "Waiting on you" lists what needs the person, from what the product keeps; ADR-0124: browser
// notifications of it, generic, to whoever does not have the app open.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const dan = { subject: "google-dan", email: "dan@acme.test", name: "Dan" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";
const CANARY = "zebra-canary-7731";

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

/**
 * Ada's Room with Atlas given the Linear Tool and a run of hers that asks for an approval; Bea an active member of
 * it; Dan of the workspace in another Room only; Bob the Owner of another workspace.
 */
async function scenario() {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas file the Safari bug");
  const toolId = await linearTool(deps, owner, linear, { token: TOKEN });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const elsewhere = (await personIn(deps, owner.workspaceId, dan, "member")).auth;
  const other = await createRoom(deps, elsewhere, { name: "Hiring" });
  if (!other.ok) throw new Error(other.error.code);
  const outsider = (await ownerOfNewWorkspace(deps, bob, "Globex")).auth;
  const [room] = await listRooms(deps, owner);
  const ask = () =>
    askApproval(deps, owner, {
      roomId,
      agentId,
      triggerSeq: requestSeq,
      toolId,
      args: { title: `Checkout fails on Safari ${CANARY}`, team: "ENG" },
    });
  return { deps, owner, member, elsewhere, outsider, roomId, roomName: room?.name ?? "", agentId, ask };
}

const summary = async (deps: TestDeps, auth: AuthContext) => {
  const waiting = await listWaitingOnYou(deps, auth);
  return {
    approvals: waiting.approvals.map((each) => `${each.agent.name} for ${each.requestedBy.name}: ${each.operation}`),
    agentsWaiting: waiting.agentsWaiting.map((each) => `${each.agent.name}: ${each.kind}`),
    mentions: waiting.mentions.map((each) => `${each.author.name}${each.unread ? " (unread)" : ""}: ${each.snippet}`),
    unread: waiting.unread,
  };
};

// fails if: an approval is listed to who cannot decide it, to another Room's member or another workspace, or stays
// listed after it was decided
it("lists the approval to who may decide it and the waiting agent to who asked, until it is decided", async () => {
  const { deps, owner, member, elsewhere, outsider, roomId, ask } = await scenario();
  const { approvalId } = await ask();

  expect(await summary(deps, member)).toEqual({
    approvals: ["Atlas for Ada: create_issue"],
    agentsWaiting: [],
    mentions: [],
    unread: 1,
  });
  expect((await summary(deps, owner)).agentsWaiting).toEqual(["Atlas: write"]);
  expect((await summary(deps, owner)).approvals).toEqual([]);
  expect(await summary(deps, elsewhere)).toEqual({ approvals: [], agentsWaiting: [], mentions: [], unread: 0 });
  expect(await summary(deps, outsider)).toEqual({ approvals: [], agentsWaiting: [], mentions: [], unread: 0 });

  const decided = await decideApproval(deps, member, {
    roomId,
    approvalId,
    eventId: randomUUID(),
    decision: "approve",
  });
  expect(decided.ok).toBe(true);
  expect((await summary(deps, member)).approvals).toEqual([]);
  expect((await summary(deps, owner)).agentsWaiting).toEqual([]);
});

// fails if: a mention is not listed, stays unread after the Room was read, or reaches someone outside the Room
it("lists a mention as unread until the person reads the Room past it", async () => {
  const { deps, owner, member, elsewhere, roomId } = await scenario();
  const text = "@Ada can you check the numbers?";
  const posted = await postMessage(deps, member, {
    roomId,
    eventId: randomUUID(),
    text,
    mentions: [{ type: "user", id: owner.userId }],
    mentionSpans: [{ type: "user", id: owner.userId, start: 0, end: 4 }],
  });
  if (!posted.ok) throw new Error(posted.error.code);

  expect((await summary(deps, owner)).mentions).toEqual([`Bea (unread): ${text}`]);
  expect((await summary(deps, owner)).unread).toBe(1);
  expect((await summary(deps, member)).mentions).toEqual([]);
  expect((await summary(deps, elsewhere)).mentions).toEqual([]);

  await markRoomRead(deps, owner, { roomId, seq: posted.value.event.seq });
  expect((await summary(deps, owner)).mentions).toEqual([`Bea: ${text}`]);
  expect((await summary(deps, owner)).unread).toBe(0);
});

// fails if: a push carries the request, goes to someone with the app open, to who cannot decide, or to another workspace
it("pushes a generic notice to who it waits on and is away, never the request", async () => {
  const { deps, owner, member, elsewhere, outsider, roomName, ask } = await scenario();
  for (const [auth, endpoint] of [
    [owner, "https://push.test/ada"],
    [member, "https://push.test/bea"],
    [elsewhere, "https://push.test/dan"],
    [outsider, "https://push.test/bob"],
  ] as const) {
    const subscribed = await subscribeToPush(deps, auth, { endpoint, p256dh: "key", auth: "secret" });
    expect(subscribed.ok).toBe(true);
  }

  await ask();
  expect(deps.webPush.sent.map((each) => [each.endpoint, each.message.body]).sort()).toEqual([
    ["https://push.test/ada", `Atlas is waiting on you in #${roomName}`],
    ["https://push.test/bea", `Atlas needs your approval in #${roomName}`],
  ]);
  expect(JSON.stringify(deps.webPush.sent)).not.toContain(CANARY);
});

// fails if: a mention's push carries the message, a subscription the push service dropped is kept, or a person with
// the app open is pushed
it("pushes who mentioned and where, and forgets a subscription the service dropped", async () => {
  const { deps, owner, member, roomId, roomName } = await scenario();
  await subscribeToPush(deps, owner, { endpoint: "https://push.test/ada", p256dh: "key", auth: "secret" });
  await subscribeToPush(deps, owner, { endpoint: "https://push.test/ada-old", p256dh: "key", auth: "secret" });
  deps.webPush.forget("https://push.test/ada-old");
  const mention = async (text: string) => {
    const posted = await postMessage(deps, member, {
      roomId,
      eventId: randomUUID(),
      text,
      mentions: [{ type: "user", id: owner.userId }],
      mentionSpans: [{ type: "user", id: owner.userId, start: 0, end: 4 }],
    });
    if (!posted.ok) throw new Error(posted.error.code);
  };

  await mention(`@Ada ${CANARY}`);
  expect(deps.webPush.sent).toEqual([
    {
      endpoint: "https://push.test/ada",
      message: {
        title: "Agora",
        body: `Bea mentioned you in #${roomName}`,
        url: expect.stringMatching(/^\/rooms\/room_/),
        tag: expect.stringMatching(/^mention:room_/),
      },
    },
  ]);
  deps.webPush.sent.length = 0;
  await mention("@Ada again");
  // The dropped subscription was forgotten: only one browser is tried.
  expect(deps.webPush.sent.map((each) => each.endpoint)).toEqual(["https://push.test/ada"]);

  // With the app open, Ada is told in it, not by her browser.
  deps.webPush.sent.length = 0;
  await markActiveInApp(deps, owner);
  await mention("@Ada once more");
  expect(deps.webPush.sent).toEqual([]);
});
