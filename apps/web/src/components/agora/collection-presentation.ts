import type { CollectionAudienceImpactResponse, CollectionResponse } from "@agora/contracts";
import { andList } from "@/lib/connections.ts";

type Audience = CollectionResponse["audience"];
type Knowledge = { name: string; audience?: Audience };

export const contentManagement = (collection: Pick<CollectionResponse, "canManage" | "canManageContent">) =>
  collection.canManageContent ?? collection.canManage;

/** #946: only who manages the Library's content removes a Collection, and never the Company. */
export const collectionRemovable = (
  collection: Pick<CollectionResponse, "canManage" | "canManageContent" | "isCompany">,
) => contentManagement(collection) && collection.isCompany !== true;

export const collectionRole = (value: string): "reader" | "maintainer" =>
  value === "maintainer" ? "maintainer" : "reader";

/** #1409: the Company reads as the whole company's, every other open Collection as open to everyone. */
export const collectionAudience = (audience: Audience, isCompany?: boolean): string | null =>
  isCompany === true
    ? "Whole company"
    : audience === undefined
      ? null
      : audience === "open"
        ? "Open to everyone"
        : "Restricted";

/**
 * #944: the sections of Library's Collections, open ones first, each in the order the API gives; one without a
 * Collection is left out. A Collection the API sends without an audience predates ADR-0101, when every Collection was
 * read only through grants, so it is restricted.
 */
export function collectionSections<T extends { audience?: Audience }>(collections: T[]) {
  return [
    { label: "Open to everyone", collections: collections.filter((one) => one.audience === "open") },
    { label: "Restricted", collections: collections.filter((one) => one.audience !== "open") },
  ].filter((section) => section.collections.length > 0);
}

export const collectionMaintainers = (people?: Array<{ name: string }>): string | null =>
  people === undefined || people.length === 0
    ? null
    : `Maintained by ${people.map((person) => person.name).join(", ")}`;

export const collectionAccess = (collection: Knowledge, owners: number, grants: number) => ({
  label: collection.audience === "open" ? "Access" : `Access · ${owners + grants}`,
  description:
    collection.audience === "open"
      ? "Everyone in this workspace can read this Collection, including people who join later. Maintainers manage its name, description and access."
      : `People with access can use ${collection.name} and give it to the agents they edit. Owners always have access.`,
  empty:
    grants === 0 && collection.audience !== "open"
      ? `Only Owners have access to ${collection.name}. Give access to people of the workspace so they can use it in their Rooms.`
      : null,
});

export const editorAudience = (audience: Audience | "", editing: boolean) =>
  `${audience === "open" ? "Everyone in this workspace, including people who join later, can read this Collection." : "Only Owners and people given access can read this Collection."} ${editing ? "Change it from the Access tab, which shows who loses access first." : "You can assign maintainers in Access after creating it."}`;

export function revokePresentation(collection: Knowledge, person: { name: string | null }) {
  const name = person.name ?? "Former member";
  const kind = collection.audience === "open" ? "role" : "access";
  return {
    title: `Remove ${name}'s ${kind}?`,
    description:
      collection.audience === "open"
        ? `${name}'s individual role in ${collection.name} will be removed. They can still read it and give it to agents because it is open to everyone in this workspace.`
        : `${name} can't use ${collection.name} or give it to agents anymore. You can give access again later.`,
    confirmLabel: `Remove ${kind}`,
    submittingText: `Removing ${kind}…`,
  };
}

export function collectionMetadata(collection: Pick<CollectionResponse, "audience" | "maintainers" | "isCompany">) {
  return [collectionAudience(collection.audience, collection.isCompany), collectionMaintainers(collection.maintainers)]
    .filter((value) => value !== null)
    .join(" · ");
}

type ImpactPerson = Pick<CollectionAudienceImpactResponse["people"][number], "rooms" | "otherRooms">;

/** ADR-0104: what restricting does to one person: kept with a grant, or the Rooms they are suspended in. */
export function impactOf(person: ImpactPerson, keeps: boolean): string {
  if (keeps) return "Keeps reading · given access";
  const others =
    person.otherRooms === 0 ? [] : [`${person.otherRooms} other Room${person.otherRooms === 1 ? "" : "s"}`];
  const rooms = [...person.rooms.map((room) => room.name), ...others];
  return rooms.length === 0 ? "Loses access" : `Loses access · suspended in ${andList(rooms)}`;
}

export const restrictSummary = (losing: number) =>
  `${losing === 0 ? "Nobody else loses" : losing === 1 ? "1 person loses" : `${losing} people lose`} access. Owners and maintainers keep it.`;

export const agentsKnowing = (agents: Array<{ name: string }>) =>
  agents.length === 0
    ? "No agent knows it."
    : `Agents that know it: ${andList(agents.map((agent) => agent.name))}. In each Room, they only answer with what every member can read.`;

export const openPresentation = (name: string) => ({
  title: `Open ${name} to everyone?`,
  description:
    "Everyone in this workspace, including people who join later, can read it and give it to their agents. People and agents suspended only for lacking it come back.",
  confirmLabel: "Open to everyone",
  submittingText: "Opening to everyone…",
});
