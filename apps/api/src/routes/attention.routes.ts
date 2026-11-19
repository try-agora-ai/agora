import {
  MessageSearchQuery,
  type MessageSearchResponse,
  type PushSettingsResponse,
  PushSubscriptionBody,
  PushUnsubscribeBody,
  toPublicId,
  type WaitingOnYouResponse,
} from "@agora/contracts";
import {
  type Deps,
  listWaitingOnYou,
  readPushSettings,
  searchMessages,
  subscribeToPush,
  unsubscribeFromPush,
} from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

// The page of the search shows more than the sidebar's (#651), which shows 20.
const SEARCH_LIMIT = 50;

type Author = { type: "user" | "agent"; id: string; name: string };
const authorDto = (author: Author) =>
  author.type === "user"
    ? { type: "user" as const, id: toPublicId("user", author.id), name: author.name }
    : { type: "agent" as const, id: toPublicId("agent", author.id), name: author.name };
const placeDto = (place: { roomId: string; roomName: string | null }) => ({
  roomId: toPublicId("room", place.roomId),
  roomName: place.roomName,
});

/** ADR-0125: the search of messages. The query is never logged nor counted: it is often a part of a message. */
export const searchRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("/messages", validate("query", MessageSearchQuery), async (c) => {
      const found = await searchMessages(deps, c.get("auth"), { query: c.req.valid("query").q, limit: SEARCH_LIMIT });
      const body: MessageSearchResponse = {
        messages: found.map((message) => ({
          roomId: toPublicId("room", message.roomId),
          roomName: message.roomName,
          roomArchived: message.roomArchived,
          seq: message.seq,
          author: authorDto(message.author),
          createdAt: message.createdAt.toISOString(),
          snippet: message.snippet,
        })),
      };
      return c.json(body, 200);
    });

/** ADR-0126: "Waiting on you", what needs the person now. */
export const waitingRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get(
      // Stryker disable next-line StringLiteral: mounted at /waiting, "/" and "" are the same path to Hono.
      "/",
      async (c) => {
        const waiting = await listWaitingOnYou(deps, c.get("auth"));
        const body: WaitingOnYouResponse = {
          approvals: waiting.approvals.map((each) => ({
            ...placeDto(each),
            approvalId: toPublicId("approval", each.approvalId),
            agent: { id: toPublicId("agent", each.agent.id), name: each.agent.name },
            requestedBy: { id: toPublicId("user", each.requestedBy.id), name: each.requestedBy.name },
            toolName: each.toolName,
            operation: each.operation,
            createdAt: each.createdAt.toISOString(),
            expiresAt: each.expiresAt.toISOString(),
          })),
          agentsWaiting: waiting.agentsWaiting.map((each) => ({
            ...placeDto(each),
            approvalId: toPublicId("approval", each.approvalId),
            agent: { id: toPublicId("agent", each.agent.id), name: each.agent.name },
            kind: each.kind,
            toolName: each.toolName,
            operation: each.operation,
            createdAt: each.createdAt.toISOString(),
            expiresAt: each.expiresAt.toISOString(),
          })),
          failures: waiting.failures.map((each) => ({
            ...placeDto(each),
            agent: { id: toPublicId("agent", each.agent.id), name: each.agent.name },
            status: each.status,
            runId: toPublicId("run", each.runId),
            count: each.count,
            lastAt: each.lastAt.toISOString(),
          })),
          mentions: waiting.mentions.map((each) => ({
            ...placeDto(each),
            firstSeq: each.firstSeq,
            count: each.count,
            mentionedBy: each.mentionedBy.map(authorDto),
            lastAt: each.lastAt.toISOString(),
          })),
          updates: waiting.updates.map((each) => ({
            ...placeDto(each),
            directWith:
              each.directWith === null
                ? null
                : { id: toPublicId("user", each.directWith.id), name: each.directWith.name },
            lastSeq: each.lastSeq,
            firstUnreadSeq: each.firstUnreadSeq,
            unread: each.unread,
            count: each.count,
            people: each.people,
            story: each.story,
            lastAt: each.lastAt.toISOString(),
          })),
          needsYou: waiting.needsYou,
          updatesSinceYouLeft: waiting.updatesSinceYouLeft,
        };
        return c.json(body, 200);
      },
    );

const PUSH_UNAVAILABLE = {
  status: 404,
  code: "push_unavailable",
  title: "Browser notifications are not available on this server",
} as const;

/** ADR-0124: browser notifications, the person's own browsers. The endpoint is never logged: it names a device. */
export const pushRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get(
      // Stryker disable next-line StringLiteral: mounted at /push, "/" and "" are the same path to Hono.
      "/",
      async (c) => {
        const body: PushSettingsResponse = await readPushSettings(deps, c.get("auth"));
        return c.json(body, 200);
      },
    )
    .post("/subscriptions", validate("json", PushSubscriptionBody), async (c) => {
      const { endpoint, keys } = c.req.valid("json");
      const result = await subscribeToPush(deps, c.get("auth"), { endpoint, p256dh: keys.p256dh, auth: keys.auth });
      if (!result.ok) return problem(c, PUSH_UNAVAILABLE);
      return c.body(null, 204);
    })
    .delete("/subscriptions", validate("json", PushUnsubscribeBody), async (c) => {
      await unsubscribeFromPush(deps, c.get("auth"), c.req.valid("json"));
      return c.body(null, 204);
    });
