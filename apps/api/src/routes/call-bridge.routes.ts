import { createHash, timingSafeEqual } from "node:crypto";
import {
  BridgeCallParam,
  type BridgeCallsResponse,
  type BridgeJoinResponse,
  BridgeSpeechEndedBody,
  BridgeSpeechParam,
  type BridgeSpeechResponse,
  BridgeUtteranceBody,
  type BridgeUtteranceResponse,
  fromPublicId,
  toPublicId,
} from "@agora/contracts";
import {
  type Deps,
  endBridgeSpeech,
  joinCallAsBridge,
  listBridgeCalls,
  receiveBridgeUtterance,
  takeBridgeSpeech,
} from "@agora/domain";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { factory } from "../http/factory.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

/** #1217: the most a wait of the bridge for the call's next reply is held open; it asks again right after. */
const MAX_SPEECH_WAIT_MS = 25_000;
const SpeechWaitQuery = z.strictObject({ waitMs: z.coerce.number().int().min(0).max(MAX_SPEECH_WAIT_MS).optional() });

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
    )
    .get("/calls/:callId/speech", validate("param", BridgeCallParam), validate("query", SpeechWaitQuery), async (c) => {
      const callId = fromPublicId("call", c.req.valid("param").callId);
      if (callId === undefined) return problem(c, notFound);
      const taken = await takeBridgeSpeech({ ...deps, logger: c.get("logger") }, callId, {
        waitMs: c.req.valid("query").waitMs ?? 0,
        // The bridge gone (its session left the call) ends the wait.
        signal: c.req.raw.signal,
      });
      if (!taken.ok) return problem(c, notFound);
      const speech = taken.value;
      if (speech === null) return c.body(null, 204);
      const iso = (at: Date | null) => at?.toISOString() ?? null;
      return c.json({
        runId: toPublicId("run", speech.runId),
        agentId: toPublicId("agent", speech.agentId),
        text: speech.text,
        triggerSeq: speech.triggerSeq,
        times: {
          lineAt: iso(speech.times.lineAt),
          runQueuedAt: speech.times.runQueuedAt.toISOString(),
          runStartedAt: iso(speech.times.runStartedAt),
          replyPostedAt: speech.times.replyPostedAt.toISOString(),
          handedAt: speech.times.handedAt.toISOString(),
        },
      } satisfies BridgeSpeechResponse);
    })
    .post(
      "/calls/:callId/speech/:runId/ended",
      validate("param", BridgeSpeechParam),
      validate("json", BridgeSpeechEndedBody),
      async (c) => {
        const params = c.req.valid("param");
        const callId = fromPublicId("call", params.callId);
        const runId = fromPublicId("run", params.runId);
        if (callId === undefined || runId === undefined) return problem(c, notFound);
        const ended = await endBridgeSpeech(
          { ...deps, logger: c.get("logger") },
          { callId, runId, outcome: c.req.valid("json").outcome },
        );
        if (!ended.ok) return problem(c, notFound);
        return c.body(null, 204);
      },
    );
