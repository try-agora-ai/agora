import {
  fromPublicId,
  type RoomCollectionListResponse,
  type RoomKnowledgeResponse,
  RoomParam,
  toPublicId,
} from "@agora/contracts";
import { type Deps, listRoomCollections, readRoomKnowledge } from "@agora/domain";
import { Hono } from "hono";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { NOT_FOUND } from "./rooms.problems.ts";

// The schemas already checked the prefixes; the conversion cannot fail here.
const roomIdOf = (param: { roomId: string }) => fromPublicId("room", param.roomId) ?? "";

/**
 * The Collections of a Room (#248), which its agents bring (ADR-0082); #758: nobody links or unlinks one in the Room
 * anymore. Mounted only by `roomRoutes`, behind its session and workspace check.
 */
export const roomCollectionRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>()
    .get("/:roomId/collections", validate("param", RoomParam), async (c) => {
      const result = await listRoomCollections(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        roomIdOf(c.req.valid("param")),
      );
      if (!result.ok) return problem(c, NOT_FOUND);
      const body: RoomCollectionListResponse = {
        collections: result.value.map((linked) => ({
          id: toPublicId("collection", linked.collectionId),
          name: linked.name,
          linkedBy: toPublicId("user", linked.linkedBy),
          linkedAt: linked.linkedAt.toISOString(),
          connectionKinds: linked.connectionKinds,
        })),
      };
      return c.json(body, 200);
    })
    // #758 (ADR-0082): what the read-only Knowledge shows beyond the list, a reading of its own beside it.
    .get("/:roomId/knowledge", validate("param", RoomParam), async (c) => {
      const result = await readRoomKnowledge(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        roomIdOf(c.req.valid("param")),
      );
      if (!result.ok) return problem(c, NOT_FOUND);
      const body: RoomKnowledgeResponse = {
        brought: result.value.brought.map((each) => ({
          collectionId: toPublicId("collection", each.collectionId),
          agentIds: each.agentIds.map((agentId) => toPublicId("agent", agentId)),
        })),
        required: result.value.required.map((each) => ({
          collectionId: toPublicId("collection", each.collectionId),
          name: each.name,
        })),
      };
      return c.json(body, 200);
    });
