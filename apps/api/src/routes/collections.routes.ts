import {
  ChangeCollectionAudienceBody,
  type CollectionAgentsResponse,
  type CollectionAudienceImpactResponse,
  CollectionFileParam,
  CollectionGrantBody,
  type CollectionGrantListResponse,
  CollectionGrantParam,
  CollectionGroupParam,
  type CollectionGroupsResponse,
  CollectionItemsBody,
  type CollectionListResponse,
  CollectionParam,
  type CollectionPeopleResponse,
  type CollectionResponse,
  type CollectionRoomsResponse,
  CreateCollectionBody,
  fromPublicId,
  RenameCollectionBody,
  toPublicId,
  UploadLibraryFileForm,
} from "@agora/contracts";
import {
  type CollectionView,
  changeCollectionAudience,
  createCollection,
  type Deps,
  type DerivedMemoryView,
  getCollectionWithMemory,
  grantAccess,
  grantGroupAccess,
  listCollectionGroups,
  listCollectionPeople,
  listCollectionRooms,
  listCollections,
  listGrants,
  previewCollectionAudience,
  removeCollection,
  removeCollectionFile,
  renameCollection,
  revokeAccess,
  revokeGroupAccess,
  setCollectionItems,
  uploadCollectionFileWithinPlan,
} from "@agora/domain";
import { recordGrantChange, recordLibraryUpload, recordMemberAccessChanges } from "@agora/telemetry";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { fileBodyLimit, fileTooLarge, fileTypeNotSupported, storageLimitReached } from "../http/file-upload.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { groupIdOf, groupProblem } from "./groups.routes.ts";
import { toLibraryFileDto } from "./library.routes.ts";
import { toDerivedMemoryDto } from "./memory-propagation.dto.ts";

const toCollectionDto = (collection: CollectionView & { memory?: DerivedMemoryView[] }): CollectionResponse => ({
  ...(collection.memory?.length && { memory: collection.memory.map(toDerivedMemoryDto) }),
  id: toPublicId("collection", collection.id),
  name: collection.name,
  description: collection.description,
  audience: collection.audience === "open" ? "open" : "restricted",
  canManageContent: collection.canManageContent,
  isCompany: collection.isCompany,
  maintainers: collection.maintainers.map((person) => ({ id: toPublicId("user", person.id), name: person.name })),
  items: collection.items.map((item) => ({
    dataSourceId: toPublicId("dataSource", item.dataSourceId),
    nodeId: item.nodeId,
    title: item.title,
    nodeKind: item.nodeKind,
    inCollectionFolder: item.inCollectionFolder,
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
  | { code: "audience_impact_changed" }
  | { code: "collection_name_taken" }
  | { code: "data_source_not_found" }
  | { code: "node_not_found" }
  | { code: "file_not_found" }
  | { code: "source_unavailable" }
  | { code: "collection_in_use"; roomCount: number; agentCount: number }
  | { code: "company_collection_fixed" };

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** #754: "It is linked to 2 Rooms and known by 1 agent. Take it out of them first." */
function inUseDetail(use: { roomCount: number; agentCount: number }): string {
  const uses = [
    ...(use.roomCount > 0 ? [`linked to ${counted(use.roomCount, "Room")}`] : []),
    ...(use.agentCount > 0 ? [`known by ${counted(use.agentCount, "agent")}`] : []),
  ];
  return `It is ${uses.join(" and ")}. Take it out of them first.`;
}

// The `detail` of the field errors starts with the field, as the 400 of the contract does: the form shows it there.
function collectionProblem(c: Context, error: CollectionError) {
  switch (error.code) {
    // Whoever cannot see the Collection gets the answer of one that does not exist (#245).
    case "collection_not_found":
    case "person_not_found":
    // #955: a file that is not in the Collection's folder, of the Library or of another Collection included.
    case "file_not_found":
      return problem(c, { status: 404, code: "not_found", title: "Not found" });
    case "source_unavailable":
      return problem(c, {
        status: 503,
        code: "source_unavailable",
        title: "The Library did not answer",
        detail: "Try again in a few minutes.",
      });
    // The person sees the Collection, or is asking to create one: 403, not 404.
    case "forbidden":
      return problem(c, {
        status: 403,
        code: "forbidden",
        title: "You cannot manage this Collection",
        detail: "Ask an Owner of the workspace.",
      });
    // ADR-0104: someone the confirmation did not list would lose access; the web reads the impact again.
    case "audience_impact_changed":
      return problem(c, {
        status: 409,
        code: "audience_impact_changed",
        title: "Who reads this Collection changed",
        detail: "Review who loses access again before restricting it.",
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
        extensions: error.agentCount > 0 ? { agentCount: error.agentCount } : {},
      });
    case "company_collection_fixed":
      return problem(c, {
        status: 409,
        code: "company_collection_fixed",
        title: "The Company stays as it is",
        detail: "The Company is open to everyone in the workspace; it cannot be restricted, renamed or removed.",
      });
    default:
      return assertNever(error);
  }
}

/** A group's grant: a group not of the workspace answers first, under its lock; then the Collection (404 or 403). */
const groupGrantProblem = (
  c: Context,
  error: { code: "collection_not_found" } | { code: "forbidden" } | { code: "group_not_found" },
) => (error.code === "group_not_found" ? groupProblem(c, error) : collectionProblem(c, error));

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
        description: body.description,
        audience: body.audience,
        groupIds: body.groupIds?.map((groupId) => groupIdOf({ groupId })),
        userIds: body.userIds?.map((userId) => userIdOf({ userId })),
        items: itemsOf(body),
      });
      if (!result.ok) {
        // #1409: a chosen group not of the workspace is answered as one that does not exist.
        if (result.error.code === "group_not_found") return groupProblem(c, result.error);
        return collectionProblem(c, result.error);
      }
      return c.json(toCollectionDto(result.value), 201);
    })
    .get("/:collectionId", validate("param", CollectionParam), async (c) => {
      const result = await getCollectionWithMemory(deps, c.get("auth"), collectionIdOf(c.req.valid("param")));
      if (!result.ok) return collectionProblem(c, result.error);
      return c.json(toCollectionDto(result.value), 200);
    })
    .patch("/:collectionId", validate("param", CollectionParam), validate("json", RenameCollectionBody), async (c) => {
      const result = await renameCollection(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        collectionIdOf(c.req.valid("param")),
        c.req.valid("json").name,
        c.req.valid("json").description,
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
    // #911: Owner or maintainer sends a file straight to the Collection (ADR-0101); the same form and answer as the
    // Library's.
    .post(
      "/:collectionId/files",
      validate("param", CollectionParam),
      fileBodyLimit(deps),
      validate("form", UploadLibraryFileForm),
      async (c) => {
        const { file } = c.req.valid("form");
        const result = await uploadCollectionFileWithinPlan(
          { ...deps, logger: c.get("logger") },
          c.get("auth"),
          collectionIdOf(c.req.valid("param")),
          { name: file.name, content: new Uint8Array(await file.arrayBuffer()) },
        );
        if (result.ok) {
          recordLibraryUpload("accepted");
          return c.json(toLibraryFileDto(result.value), 202);
        }
        switch (result.error.code) {
          case "file_too_large":
            recordLibraryUpload(result.error.code);
            return fileTooLarge(c, deps.libraryUpload.maxBytes);
          case "file_type_not_supported":
            recordLibraryUpload(result.error.code);
            return fileTypeNotSupported(c);
          case "storage_limit_reached":
            recordLibraryUpload(result.error.code);
            return storageLimitReached(c);
          default:
            // Who does not see the Collection is counted as refused, as whoever cannot send.
            recordLibraryUpload("forbidden");
            return collectionProblem(c, result.error);
        }
      },
    )
    // #955: Owner or maintainer removes a file of the Collection's own folder (ADR-0101).
    .delete("/:collectionId/files/:fileId", validate("param", CollectionFileParam), async (c) => {
      const param = c.req.valid("param");
      const result = await removeCollectionFile(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        collectionIdOf(param),
        // Stryker disable next-line StringLiteral: `CollectionFileParam` already checked the prefix; the fallback is never read.
        fromPublicId("file", param.fileId) ?? "",
      );
      if (!result.ok) return collectionProblem(c, result.error);
      return c.body(null, 204);
    })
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
    // #758 (ADR-0082): the agents of Used by, a reading of its own beside `/rooms`.
    .get("/:collectionId/agents", validate("param", CollectionParam), async (c) => {
      const result = await listCollectionRooms(deps, c.get("auth"), collectionIdOf(c.req.valid("param")));
      if (!result.ok) return collectionProblem(c, result.error);
      const body: CollectionAgentsResponse = {
        agents: result.value.agents.map((agent) => ({ id: toPublicId("agent", agent.id), name: agent.name })),
        otherAgents: result.value.otherAgents,
      };
      return c.json(body, 200);
    })
    .get("/:collectionId/people", validate("param", CollectionParam), async (c) => {
      const result = await listCollectionPeople(deps, c.get("auth"), collectionIdOf(c.req.valid("param")));
      if (!result.ok) return collectionProblem(c, result.error);
      const body: CollectionPeopleResponse = {
        people: result.value.map((person) => ({
          userId: toPublicId("user", person.userId),
          name: person.name,
          email: person.email,
          photoVersion: person.photoVersion,
          role: person.role,
          canCreateAgents: person.canCreateAgents,
          allowedToCreateAgents: person.allowedToCreateAgents,
        })),
      };
      return c.json(body, 200);
    })
    // ADR-0104: what restricting the Collection takes, and the change of its audience.
    .get("/:collectionId/audience-impact", validate("param", CollectionParam), async (c) => {
      const result = await previewCollectionAudience(deps, c.get("auth"), collectionIdOf(c.req.valid("param")));
      if (!result.ok) return collectionProblem(c, result.error);
      const body: CollectionAudienceImpactResponse = {
        people: result.value.people.map((person) => ({
          id: toPublicId("user", person.userId),
          name: person.name,
          rooms: person.rooms.map((room) => ({ id: toPublicId("room", room.id), name: room.name })),
          otherRooms: person.otherRooms,
        })),
        agents: result.value.agents.map((agent) => ({ id: toPublicId("agent", agent.id), name: agent.name })),
      };
      return c.json(body, 200);
    })
    .put(
      "/:collectionId/audience",
      validate("param", CollectionParam),
      validate("json", ChangeCollectionAudienceBody),
      async (c) => {
        const body = c.req.valid("json");
        const userIds = (ids: string[]) => ids.map((userId) => userIdOf({ userId }));
        const result = await changeCollectionAudience(
          { ...deps, logger: c.get("logger") },
          c.get("auth"),
          body.audience === "open"
            ? { collectionId: collectionIdOf(c.req.valid("param")), audience: body.audience }
            : {
                collectionId: collectionIdOf(c.req.valid("param")),
                audience: body.audience,
                keepUserIds: userIds(body.keepUserIds),
                removeUserIds: userIds(body.removeUserIds),
              },
        );
        if (!result.ok) return collectionProblem(c, result.error);
        for (let kept = 0; kept < result.value.kept; kept += 1) recordGrantChange("grant");
        recordMemberAccessChanges({ suspended: result.value.suspended, reinstated: result.value.reinstated });
        return c.body(null, 204);
      },
    )
    .get("/:collectionId/grants", validate("param", CollectionParam), async (c) => {
      const result = await listGrants(deps, c.get("auth"), collectionIdOf(c.req.valid("param")));
      if (!result.ok) return collectionProblem(c, result.error);
      const body: CollectionGrantListResponse = {
        grants: result.value.map((grant) => ({
          person: { id: toPublicId("user", grant.userId), name: grant.name },
          grantedBy: { id: toPublicId("user", grant.grantedBy.id), name: grant.grantedBy.name },
          grantedAt: grant.grantedAt.toISOString(),
          role: grant.role === "maintainer" ? "maintainer" : "reader",
        })),
      };
      return c.json(body, 200);
    })
    .patch(
      "/:collectionId/grants/:userId",
      validate("param", CollectionGrantParam),
      validate("json", CollectionGrantBody),
      async (c) => {
        const param = c.req.valid("param");
        const result = await grantAccess({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          collectionId: collectionIdOf(param),
          userId: userIdOf(param),
          role: c.req.valid("json").role,
        });
        if (!result.ok) return collectionProblem(c, result.error);
        if (result.value.granted) recordGrantChange("grant");
        recordMemberAccessChanges({ suspended: 0, reinstated: result.value.reinstated });
        return c.body(null, 204);
      },
    )
    // #951 (ADR-0105): the groups with access to the Collection, and the ones that could receive it.
    .get("/:collectionId/groups", validate("param", CollectionParam), async (c) => {
      const result = await listCollectionGroups(deps, c.get("auth"), collectionIdOf(c.req.valid("param")));
      if (!result.ok) return collectionProblem(c, result.error);
      const summary = (group: { id: string; name: string; memberCount: number }) => ({
        id: toPublicId("group", group.id),
        name: group.name,
        memberCount: group.memberCount,
      });
      const body: CollectionGroupsResponse = {
        grants: result.value.grants.map((grant) => ({
          group: summary({ id: grant.groupId, name: grant.name, memberCount: grant.memberCount }),
          role: grant.role,
          grantedBy: { id: toPublicId("user", grant.grantedBy.id), name: grant.grantedBy.name },
          grantedAt: grant.grantedAt.toISOString(),
        })),
        groups: result.value.groups.map(summary),
      };
      return c.json(body, 200);
    })
    // As a person's grant: PUT grants (keeping a maintainer one), PATCH sets the role, DELETE revokes; all idempotent.
    .put("/:collectionId/groups/:groupId", validate("param", CollectionGroupParam), async (c) => {
      const param = c.req.valid("param");
      const result = await grantGroupAccess({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        collectionId: collectionIdOf(param),
        groupId: groupIdOf(param),
      });
      if (!result.ok) return groupGrantProblem(c, result.error);
      recordMemberAccessChanges({ suspended: 0, reinstated: result.value.reinstated });
      return c.body(null, 204);
    })
    .patch(
      "/:collectionId/groups/:groupId",
      validate("param", CollectionGroupParam),
      validate("json", CollectionGrantBody),
      async (c) => {
        const param = c.req.valid("param");
        const result = await grantGroupAccess({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          collectionId: collectionIdOf(param),
          groupId: groupIdOf(param),
          role: c.req.valid("json").role,
        });
        if (!result.ok) return groupGrantProblem(c, result.error);
        recordMemberAccessChanges({ suspended: 0, reinstated: result.value.reinstated });
        return c.body(null, 204);
      },
    )
    .delete("/:collectionId/groups/:groupId", validate("param", CollectionGroupParam), async (c) => {
      const param = c.req.valid("param");
      const result = await revokeGroupAccess({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        collectionId: collectionIdOf(param),
        groupId: groupIdOf(param),
      });
      if (!result.ok) return groupGrantProblem(c, result.error);
      recordMemberAccessChanges({ suspended: result.value.suspended, reinstated: 0 });
      return c.body(null, 204);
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
