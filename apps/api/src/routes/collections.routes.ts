import {
  type CollectionGrantListResponse,
  CollectionGrantParam,
  CollectionItemsBody,
  type CollectionListResponse,
  CollectionParam,
  type CollectionResponse,
  type CollectionRoomsResponse,
  CreateCollectionBody,
  fromPublicId,
  RenameCollectionBody,
  toPublicId,
} from "@agora/contracts";
import {
  type CollectionView,
  createCollection,
  type Deps,
  getCollection,
  grantAccess,
  listCollectionRooms,
  listCollections,
  listGrants,
  removeCollection,
  renameCollection,
  revokeAccess,
  setCollectionItems,
} from "@agora/domain";
import { recordGrantChange, recordMemberAccessChanges } from "@agora/telemetry";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const toCollectionDto = (collection: CollectionView): CollectionResponse => ({
  id: toPublicId("collection", collection.id),
  name: collection.name,
  items: collection.items.map((item) => ({
    dataSourceId: toPublicId("dataSource", item.dataSourceId),
    nodeId: item.nodeId,
    title: item.title,
    nodeKind: item.nodeKind,
  })),
  createdAt: collection.createdAt.toISOString(),
  canManage: collection.canManage,
});

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

type CollectionError =
  | { code: "collection_not_found" }
  | { code: "person_not_found" }
  | { code: "forbidden" }
  | { code: "collection_name_taken" }
  | { code: "data_source_not_found" }
  | { code: "node_not_found" }
  | { code: "collection_in_use"; roomCount: number; agentCount: number };

const counted = (count: number, one: string, many: string) => (count === 1 ? one : `${count} ${many}`);

/** "It is linked to 2 Rooms and known by an agent. Unlink it and change the agent first." */
function inUseDetail(use: { roomCount: number; agentCount: number }): string {
  const linked = use.roomCount > 0 ? `linked to ${counted(use.roomCount, "a Room", "Rooms")}` : null;
  const known = use.agentCount > 0 ? `known by ${counted(use.agentCount, "an agent", "agents")}` : null;
  const steps = [
    ...(linked ? ["unlink it"] : []),
    ...(known ? [`change ${use.agentCount === 1 ? "the agent" : "the agents"}`] : []),
  ];
  const first = steps.join(" and ");
  return `It is ${[linked, known].filter((part) => part !== null).join(" and ")}. ${first.charAt(0).toUpperCase()}${first.slice(1)} first.`;
}

// The `detail` of the field errors starts with the field, as the 400 of the contract does: the form shows it there.
function collectionProblem(c: Context, error: CollectionError) {
  switch (error.code) {
    // Whoever cannot see the Collection gets the answer of one that does not exist (#245).
    case "collection_not_found":
    case "person_not_found":
      return problem(c, { status: 404, code: "not_found", title: "Not found" });
    // The person sees the Collection, or is asking to create one: 403, not 404.
    case "forbidden":
      return problem(c, {
        status: 403,
        code: "forbidden",
        title: "Only Owners manage Collections and the access to them",
        detail: "Ask an Owner of the workspace.",
      });
    case "collection_name_taken":
      return problem(c, {
        status: 409,
        code: "collection_name_taken",
        title: "The name is taken",
        detail: "name: Another Collection in this workspace has this name.",
      });
    case "data_source_not_found":
      return problem(c, {
        status: 400,
        code: "data_source_not_found",
        title: "A data source is not available",
        detail: "items: One of the data sources chosen is not in this workspace.",
      });
    case "node_not_found":
      return problem(c, {
        status: 400,
        code: "node_not_found",
        title: "An item is not available",
        detail: "items: One of the pages or folders chosen is no longer in its data source.",
      });
    // #248: the web names how many Rooms to unlink it from first; #754: and how many agents know it.
    case "collection_in_use":
      return problem(c, {
        status: 409,
        code: "collection_in_use",
        title: "The Collection is in use",
        detail: inUseDetail(error),
        ...(error.roomCount > 0 ? { roomCount: error.roomCount } : {}),
        ...(error.agentCount > 0 ? { agentCount: error.agentCount } : {}),
      });
    default:
      return assertNever(error);
  }
}

// The schemas already checked the prefixes; the conversions cannot fail here.
const collectionIdOf = (param: { collectionId: string }) => fromPublicId("collection", param.collectionId) ?? "";
const userIdOf = (param: { userId: string }) => fromPublicId("user", param.userId) ?? "";
const itemsOf = (body: { items: Array<{ dataSourceId: string; nodeId?: string | undefined }> }) =>
  body.items.map((item) => ({
    dataSourceId: fromPublicId("dataSource", item.dataSourceId) ?? "",
    nodeId: item.nodeId,
  }));

export const collectionRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("/", async (c) => {
      const { collections, canCreate } = await listCollections(deps, c.get("auth"));
      const body: CollectionListResponse = {
        collections: collections.map((collection) => ({
          ...toCollectionDto(collection),
          peopleWithAccess: collection.peopleWithAccess,
          roomCount: collection.roomCount,
        })),
        canCreate,
      };
      return c.json(body, 200);
    })
    .post("/", validate("json", CreateCollectionBody), async (c) => {
      const body = c.req.valid("json");
      const result = await createCollection({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        name: body.name,
        items: itemsOf(body),
      });
      if (!result.ok) return collectionProblem(c, result.error);
      return c.json(toCollectionDto(result.value), 201);
    })
    .get("/:collectionId", validate("param", CollectionParam), async (c) => {
      const result = await getCollection(deps, c.get("auth"), collectionIdOf(c.req.valid("param")));
      if (!result.ok) return collectionProblem(c, result.error);
      return c.json(toCollectionDto(result.value), 200);
    })
    .patch("/:collectionId", validate("param", CollectionParam), validate("json", RenameCollectionBody), async (c) => {
      const result = await renameCollection(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        collectionIdOf(c.req.valid("param")),
        c.req.valid("json").name,
      );
      if (!result.ok) return collectionProblem(c, result.error);
      return c.body(null, 204);
    })
    .put(
      "/:collectionId/items",
      validate("param", CollectionParam),
      validate("json", CollectionItemsBody),
      async (c) => {
        const result = await setCollectionItems(
          { ...deps, logger: c.get("logger") },
          c.get("auth"),
          collectionIdOf(c.req.valid("param")),
          itemsOf(c.req.valid("json")),
        );
        if (!result.ok) return collectionProblem(c, result.error);
        return c.body(null, 204);
      },
    )
    .delete("/:collectionId", validate("param", CollectionParam), async (c) => {
      const result = await removeCollection(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        collectionIdOf(c.req.valid("param")),
      );
      if (!result.ok) return collectionProblem(c, result.error);
      return c.body(null, 204);
    })
    // #429: the Collection's "Used by".
    .get("/:collectionId/rooms", validate("param", CollectionParam), async (c) => {
      const result = await listCollectionRooms(deps, c.get("auth"), collectionIdOf(c.req.valid("param")));
      if (!result.ok) return collectionProblem(c, result.error);
      const body: CollectionRoomsResponse = {
        rooms: result.value.rooms.map((room) => ({ id: toPublicId("room", room.id), name: room.name })),
        otherRooms: result.value.otherRooms,
      };
      return c.json(body, 200);
    })
    .get("/:collectionId/grants", validate("param", CollectionParam), async (c) => {
      const result = await listGrants(deps, c.get("auth"), collectionIdOf(c.req.valid("param")));
      if (!result.ok) return collectionProblem(c, result.error);
      const body: CollectionGrantListResponse = {
        grants: result.value.map((grant) => ({
          person: { id: toPublicId("user", grant.userId), name: grant.name },
          grantedBy: { id: toPublicId("user", grant.grantedBy.id), name: grant.grantedBy.name },
          grantedAt: grant.grantedAt.toISOString(),
        })),
      };
      return c.json(body, 200);
    })
    // PUT and DELETE on the person's grant: both idempotent, as granting and revoking again change nothing.
    .put("/:collectionId/grants/:userId", validate("param", CollectionGrantParam), async (c) => {
      const param = c.req.valid("param");
      const result = await grantAccess({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        collectionId: collectionIdOf(param),
        userId: userIdOf(param),
      });
      if (!result.ok) return collectionProblem(c, result.error);
      if (result.value.granted) recordGrantChange("grant");
      recordMemberAccessChanges({ suspended: 0, reinstated: result.value.reinstated });
      return c.body(null, 204);
    })
    .delete("/:collectionId/grants/:userId", validate("param", CollectionGrantParam), async (c) => {
      const param = c.req.valid("param");
      const result = await revokeAccess({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        collectionId: collectionIdOf(param),
        userId: userIdOf(param),
      });
      if (!result.ok) return collectionProblem(c, result.error);
      if (result.value.revoked) recordGrantChange("revoke");
      recordMemberAccessChanges({ suspended: result.value.suspended, reinstated: 0 });
      return c.body(null, 204);
    });
