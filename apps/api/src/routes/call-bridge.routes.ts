import { createHash, timingSafeEqual } from "node:crypto";
import {
  BridgeCallParam,
  type BridgeCallsResponse,
  type BridgeJoinResponse,
  BridgeUtteranceBody,
  type BridgeUtteranceResponse,
  fromPublicId,
  toPublicId,
} from "@agora/contracts";
import { type Deps, joinCallAsBridge, listBridgeCalls, receiveBridgeUtterance } from "@agora/domain";
import { bodyLimit } from "hono/body-limit";
import { factory } from "../http/factory.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

/** Equal in constant time: both sides hashed first, so their lengths tell nothing either. */
const sameToken = (given: string, expected: string) =>
  timingSafeEqual(createHash("sha256").update(given).digest(), createHash("sha256").update(expected).digest());

const notFound = { status: 404, code: "not_found", title: "Not found" } as const;

/**
 * #1216 (ADR-0140): the call's voice bridge, on internal routes with no session: only its own token
 * (`CALL_BRIDGE_TOKEN`), checked before anything else. Without one configured, or without the call media, they answer
 * 404 as if they did not exist.
 */
export const callBridgeRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use("*", async (c, next) => {
      const expected = deps.callBridgeToken;
      if (expected === undefined || deps.callMedia === undefined) return problem(c, notFound);
      const header = c.req.header("authorization") ?? "";
      const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
      if (!sameToken(given, expected)) {
        c.get("logger").warn("call bridge refused", { reason: "token" });
        return problem(c, { status: 401, code: "unauthorized", title: "Invalid token" });
      }
      await next();
    })
    .get("/calls", async (c) => {
      const callIds = await listBridgeCalls({ ...deps, logger: c.get("logger") });
      return c.json({ calls: callIds.map((id) => ({ callId: toPublicId("call", id) })) } satisfies BridgeCallsResponse);
    })
    .post("/calls/:callId/join", validate("param", BridgeCallParam), async (c) => {
      const callId = fromPublicId("call", c.req.valid("param").callId);
      if (callId === undefined) return problem(c, notFound);
      const result = await joinCallAsBridge({ ...deps, logger: c.get("logger") }, callId);
      if (!result.ok) return problem(c, notFound);
      return c.json({
        callId: toPublicId("call", callId),
        url: result.value.url,
        room: result.value.room,
        agents: result.value.agents.map((one) => ({
          agentId: toPublicId("agent", one.agentId),
          name: one.name,
          token: one.token,
        })),
      } satisfies BridgeJoinResponse);
    })
    .post(
      "/calls/:callId/utterances",
      bodyLimit({
        maxSize: 64 * 1024,
        onError: (c) => problem(c, { status: 413, code: "bad_request", title: "Body too large" }),
      }),
      validate("param", BridgeCallParam),
      validate("json", BridgeUtteranceBody),
      async (c) => {
        const callId = fromPublicId("call", c.req.valid("param").callId);
        if (callId === undefined) return problem(c, notFound);
        const result = await receiveBridgeUtterance(
          { ...deps, logger: c.get("logger") },
          { callId, ...c.req.valid("json") },
        );
        if (!result.ok) return problem(c, notFound);
        return c.json({ seq: result.value?.seq ?? null } satisfies BridgeUtteranceResponse, 201);
      },
    );
