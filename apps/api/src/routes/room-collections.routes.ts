import {
  fromPublicId,
  type LinkableCollectionListResponse,
  LinkCollectionBody,
  type RoomCollectionListResponse,
  RoomCollectionParam,
  RoomParam,
  toPublicId,
  UnlinkCollectionBody,
} from "@agora/contracts";
import {
  type Deps,
  linkCollection,
  listLinkableCollections,
  listRoomCollections,
  unlinkCollection,
} from "@agora/domain";
import { recordRoomCollectionChange } from "@agora/telemetry";
import { Hono } from "hono";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { toRoomEventDto } from "./rooms.dto.ts";
import { NOT_FOUND, roomCollectionProblem } from "./rooms.problems.ts";

// The schemas already checked the prefixes; the conversions cannot fail here.
const roomIdOf = (param: { roomId: string }) => fromPublicId("room", param.roomId) ?? "";
const collectionIdOf = (id: string) => fromPublicId("collection", id) ?? "";

/** What the counter of links and unlinks records (#248): `ok`, `resent` or the refusal's code. */
const resultOf = (outcome: { ok: true; value: { resent: boolean } } | { ok: false; error: { code: string } }) =>
  outcome.ok ? (outcome.value.resent ? "resent" : "ok") : outcome.error.code;

/** The Collections of a Room (#248). Mounted only by `roomRoutes`, behind its session and workspace check. */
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
    .get("/:roomId/collections/linkable", validate("param", RoomParam), async (c) => {
      const result = await listLinkableCollections(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        roomIdOf(c.req.valid("param")),
      );
      if (!result.ok) return problem(c, roomCollectionProblem(result.error));
      const body: LinkableCollectionListResponse = {
        collections: result.value.map((record) => ({
          id: toPublicId("collection", record.id),
          name: record.name,
          connectionKinds: record.connectionKinds,
          itemCount: record.itemCount,
        })),
      };
      return c.json(body, 200);
    })
    .post("/:roomId/collections", validate("param", RoomParam), validate("json", LinkCollectionBody), async (c) => {
      const body = c.req.valid("json");
      const result = await linkCollection({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: roomIdOf(c.req.valid("param")),
        eventId: body.eventId,
        collectionId: collectionIdOf(body.collectionId),
      });
      recordRoomCollectionChange("link", resultOf(result));
      if (!result.ok) return problem(c, roomCollectionProblem(result.error));
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
    })
    .delete(
      "/:roomId/collections/:collectionId",
      validate("param", RoomCollectionParam),
      validate("json", UnlinkCollectionBody),
      async (c) => {
        const param = c.req.valid("param");
        const result = await unlinkCollection({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          roomId: roomIdOf(param),
          eventId: c.req.valid("json").eventId,
          collectionId: collectionIdOf(param.collectionId),
        });
        recordRoomCollectionChange("unlink", resultOf(result));
        if (!result.ok) return problem(c, roomCollectionProblem(result.error));
        return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
      },
    );
