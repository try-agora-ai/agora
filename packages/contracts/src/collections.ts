import { z } from "zod";
import { AgentId, CollectionId, DataSourceId, FileId, GroupId, RoomId, UserId } from "./ids.ts";
import { MemberResponse } from "./members.ts";
import { DerivedMemory } from "./memory-propagation.ts";

// Collections and the access to them, person by person (#245): Library → Collections, created by Owners and maintained per Collection (ADR-0101).

/** The name of a Collection: one line, unique among the active Collections of the workspace in any case. */
const CollectionName = z
  .string()
  // Before the trim, which would drop a line break at either end.
  .refine((name) => !/[\r\n\u2028\u2029]/.test(name), { error: "The name cannot contain line breaks." })
  .trim()
  .min(1, { error: "Enter a name for the Collection." })
  .max(80, { error: "Use at most 80 characters." });

/** What the Owner chose: a whole data source, without `nodeId`, or a node of it and everything below it. */
const CollectionItemBody = z.strictObject({
  dataSourceId: DataSourceId,
  /** The node's id as `GET /library/data-sources/:dataSourceId/nodes` gives it. */
  nodeId: z.string().min(1).max(512).optional(),
});

const CollectionItems = z.array(CollectionItemBody).max(100, { error: "Choose at most 100 items." });

/** Body of `POST /collections`. Defaults belong to the server: clients also parse this before sending. */
export const CreateCollectionBody = z
  .strictObject({
    name: CollectionName,
    items: CollectionItems,
    audience: z.enum(["open", "restricted"]).optional(),
    description: z.string().trim().max(2000).optional(),
    /** #1409: groups that read it from its creation, in the same step; only for a restricted one (the default). */
    groupIds: z.array(GroupId).max(100).optional(),
    /** #1409: people of the workspace who read it from its creation, likewise. */
    userIds: z.array(UserId).max(100).optional(),
  })
  .refine(
    (body) => body.audience !== "open" || ((body.groupIds ?? []).length === 0 && (body.userIds ?? []).length === 0),
    {
      error: "An open Collection is read by everyone; choose groups or people only for a restricted one.",
      path: ["groupIds"],
    },
  );

/** Body of `PATCH /collections/:collectionId`. */
export const RenameCollectionBody = z.strictObject({
  name: CollectionName,
  description: z.string().trim().max(2000).optional(),
});

/** Body of `PUT /collections/:collectionId/items`: every item the Collection has after it, the kept ones included. */
export const CollectionItemsBody = z.strictObject({ items: CollectionItems });

export const CollectionParam = z.strictObject({ collectionId: CollectionId });
export const CollectionGrantBody = z.strictObject({ role: z.enum(["reader", "maintainer"]) });

export const CollectionGrantParam = z.strictObject({ collectionId: CollectionId, userId: UserId });

/** #955: a file of the Collection's own folder, as its item's `nodeId` names it. */
export const CollectionFileParam = z.strictObject({ collectionId: CollectionId, fileId: FileId });

/**
 * Body of `PUT /collections/:collectionId/audience` (ADR-0104). Restricting names everyone the impact listed: who keeps
 * reading it, with a grant, and who stops; someone in neither list refuses the change (`audience_impact_changed`).
 */
export const ChangeCollectionAudienceBody = z.union([
  z.strictObject({ audience: z.literal("open") }),
  z.strictObject({
    audience: z.literal("restricted"),
    keepUserIds: z.array(UserId).max(1000),
    removeUserIds: z.array(UserId).max(1000),
  }),
]);

/**
 * Response of `GET /collections/:collectionId/audience-impact`, for its Owners and maintainers: who reads it only while
 * it is open, with the Rooms requiring it where they are active, named when the caller is in them and otherwise only
 * counted (#17), and the agents that know it.
 */
export const CollectionAudienceImpactResponse = z.strictObject({
  people: z.array(
    z.strictObject({
      id: UserId,
      name: z.string(),
      rooms: z.array(z.strictObject({ id: RoomId, name: z.string() })),
      otherRooms: z.number().int().min(0),
    }),
  ),
  agents: z.array(z.strictObject({ id: AgentId, name: z.string() })),
});
export type CollectionAudienceImpactResponse = z.infer<typeof CollectionAudienceImpactResponse>;

/** An item, with the title and type the Core gave when it was chosen; `nodeId` and `nodeKind` are `null` for the whole data source. */
const CollectionItemResponse = z.strictObject({
  dataSourceId: DataSourceId,
  nodeId: z.string().nullable(),
  title: z.string(),
  nodeKind: z.string().nullable(),
  /** #955: a file of the Collection's own folder, which its Owners and maintainers remove. */
  inCollectionFolder: z.boolean().optional(),
});

export const CollectionResponse = z.strictObject({
  memory: z.array(DerivedMemory).optional(),
  id: CollectionId,
  name: z.string(),
  items: z.array(CollectionItemResponse),
  createdAt: z.iso.datetime(),
  /** Whether the person asking may edit its name/description and manage access. */
  canManage: z.boolean(),
  audience: z.enum(["open", "restricted"]).optional(),
  description: z.string().optional(),
  canManageContent: z.boolean().optional(),
  /** #946: the workspace's Company, which cannot be restricted, renamed or removed. */
  isCompany: z.boolean().optional(),
  maintainers: z.array(z.strictObject({ id: UserId, name: z.string() })).optional(),
});
export type CollectionResponse = z.infer<typeof CollectionResponse>;

/**
 * Response of `GET /collections`: an Owner gets every Collection; a member, the ones they have access to. #285: for
 * an Owner, how many people were given access (Owners always have it) and how many Rooms each is in; `null` for a
 * member, whose count of Rooms would take ones they are not in. The default reads an answer of an API from before
 * #285, while the web and the API are deployed apart.
 */
export const CollectionListResponse = z.strictObject({
  collections: z.array(
    CollectionResponse.extend({
      peopleWithAccess: z.number().int().min(0).nullable().default(null),
      roomCount: z.number().int().min(0).nullable().default(null),
    }),
  ),
  /** Whether the person asking may create Collections: "New Collection" shows only then. */
  canCreate: z.boolean(),
});
export type CollectionListResponse = z.infer<typeof CollectionListResponse>;

/**
 * #429: response of `GET /collections/:collectionId/rooms`, the Collection's "Used by": the Rooms it is in that the
 * person is a member of, by name, and how many others there are, only as a number (#17).
 */
export const CollectionRoomsResponse = z.strictObject({
  rooms: z.array(z.strictObject({ id: RoomId, name: z.string() })),
  otherRooms: z.number().int().min(0),
});

/**
 * #758 (ADR-0082): response of `GET /collections/:collectionId/agents`, the rest of "Used by": the active agents whose
 * current version knows the Collection, by name those the person sees (#945), and how many others. A reading of its
 * own, so a web from before it keeps reading `/rooms` as it was while the web and the API are deployed apart.
 */
export const CollectionAgentsResponse = z.strictObject({
  agents: z.array(z.strictObject({ id: AgentId, name: z.string() })),
  otherAgents: z.number().int().min(0),
});
export type CollectionAgentsResponse = z.infer<typeof CollectionAgentsResponse>;

/**
 * #758 (ADR-0082): response of `GET /rooms/:roomId/knowledge`, for whoever reads the Room: which of its agents brought
 * each of its Collections, and its entry requirement as it stands, P9 included (ADR-0053). A reading of its own, so a
 * web from before it keeps reading `/collections` as it was.
 */
export const RoomKnowledgeResponse = z.strictObject({
  brought: z.array(z.strictObject({ collectionId: CollectionId, agentIds: z.array(AgentId) })),
  required: z.array(z.strictObject({ collectionId: CollectionId, name: z.string() })),
});
export type RoomKnowledgeResponse = z.infer<typeof RoomKnowledgeResponse>;
export type CollectionRoomsResponse = z.infer<typeof CollectionRoomsResponse>;

/** A person as the list names them; `name` is `null` once they left the workspace. */
const Person = z.strictObject({ id: UserId, name: z.string().nullable() });

/** Response of `GET /collections/:collectionId/grants`, for Owners and maintainers: who has access, the oldest grant first. */
export const CollectionGrantListResponse = z.strictObject({
  grants: z.array(
    z.strictObject({
      person: Person,
      grantedBy: Person,
      grantedAt: z.iso.datetime(),
      role: z.enum(["reader", "maintainer"]).optional(),
    }),
  ),
});
export type CollectionGrantListResponse = z.infer<typeof CollectionGrantListResponse>;

/** Response of `GET /library/data-sources`, only for Owners: what a Collection is chosen from. */
export const DataSourceListResponse = z.strictObject({
  dataSources: z.array(
    z.strictObject({ id: DataSourceId, name: z.string(), kind: z.enum(["notion", "google_drive", "upload"]) }),
  ),
});
export type DataSourceListResponse = z.infer<typeof DataSourceListResponse>;

export const DataSourceParam = z.strictObject({ dataSourceId: DataSourceId });

/** Query of `GET /library/data-sources/:dataSourceId/nodes`: the roots without `parentId`; the next page by `cursor`. */
export const NodeListQuery = z.strictObject({
  parentId: z.string().min(1).max(512).optional(),
  cursor: z.string().min(1).max(2048).optional(),
});

/** Response of `GET /library/data-sources/:dataSourceId/nodes`: the children, by title, a page at a time. */
export const NodeListResponse = z.strictObject({
  nodes: z.array(z.strictObject({ id: z.string(), title: z.string(), kind: z.string(), hasChildren: z.boolean() })),
  /** The `cursor` of the next page; `null` on the last one. */
  nextCursor: z.string().nullable(),
});
export type NodeListResponse = z.infer<typeof NodeListResponse>;

// The Collections a Room uses (#248): whoever reads the Room lists them. #758 (ADR-0082): they come from its agents,
// and nobody links or unlinks them in the Room anymore.

/**
 * #285: the kinds of Connection the active items of a Collection come from, in the order a screen names them ("Notion,
 * Google Drive and Files"); #955: `collection_folder`, the Collection's own folder. The default reads an answer of an API
 * from before #285.
 */
const ConnectionKinds = z.array(z.enum(["notion", "google_drive", "files", "collection_folder"])).default([]);

/**
 * Response of `GET /rooms/:roomId/collections`, for whoever reads the Room: its Collections by name, who linked each,
 * and where its items come from (#285).
 */
export const RoomCollectionListResponse = z.strictObject({
  collections: z.array(
    z.strictObject({
      id: CollectionId,
      name: z.string(),
      linkedBy: UserId,
      linkedAt: z.iso.datetime(),
      connectionKinds: ConnectionKinds,
    }),
  ),
});
export type RoomCollectionListResponse = z.infer<typeof RoomCollectionListResponse>;

/** Active workspace people offered only to a manager of this Collection. No invites. */
export const CollectionPeopleResponse = z.strictObject({ people: z.array(MemberResponse) });

export type CollectionPeopleResponse = z.infer<typeof CollectionPeopleResponse>;
