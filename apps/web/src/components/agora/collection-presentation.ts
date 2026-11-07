import type { CollectionResponse } from "@agora/contracts";

type Audience = CollectionResponse["audience"];
type Knowledge = { name: string; audience?: Audience };

export const contentManagement = (collection: Pick<CollectionResponse, "canManage" | "canManageContent">) =>
  collection.canManageContent ?? collection.canManage;

export const collectionRole = (value: string): "reader" | "maintainer" =>
  value === "maintainer" ? "maintainer" : "reader";

export const collectionAudience = (audience: Audience): string | null =>
  audience === undefined ? null : audience === "open" ? "Open to everyone" : "Restricted";

/**
 * #944: the sections of Library's Collections, open ones first, each in the order the API gives; one without a
 * Collection is left out. A Collection the API sends without an audience predates ADR-0101, when every Collection was
 * read only through grants, so it is restricted.
 */
export function collectionSections<T extends { audience?: Audience }>(collections: T[]) {
  return [
    { key: "open", label: "Open to everyone", collections: collections.filter((one) => one.audience === "open") },
    { key: "restricted", label: "Restricted", collections: collections.filter((one) => one.audience !== "open") },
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
      : `People with access can use ${collection.name} and link it to the Rooms they admin. Owners always have access.`,
  empty:
    grants === 0 && collection.audience !== "open"
      ? `Only Owners have access to ${collection.name}. Give access to people of the workspace so they can use it in their Rooms.`
      : null,
});

export const editorAudience = (audience: Audience | "", editing: boolean) =>
  `${audience === "open" ? "Everyone in this workspace, including people who join later, can read this Collection." : "Only Owners and people given access can read this Collection."} ${editing ? "The audience is set when the Collection is created." : "You can assign maintainers in Access after creating it."}`;

export function revokePresentation(collection: Knowledge, person: { name: string | null }) {
  const name = person.name ?? "Former member";
  const kind = collection.audience === "open" ? "role" : "access";
  return {
    title: `Remove ${name}'s ${kind}?`,
    description:
      collection.audience === "open"
        ? `${name}'s individual role in ${collection.name} will be removed. They can still read it and link it to Rooms because it is open to everyone in this workspace.`
        : `${name} can't use ${collection.name} or link it to Rooms anymore. You can give access again later.`,
    confirmLabel: `Remove ${kind}`,
    submittingText: `Removing ${kind}…`,
  };
}

export function collectionMetadata(collection: Pick<CollectionResponse, "audience" | "maintainers">) {
  return [collectionAudience(collection.audience), collectionMaintainers(collection.maintainers)]
    .filter((value) => value !== null)
    .join(" · ");
}
