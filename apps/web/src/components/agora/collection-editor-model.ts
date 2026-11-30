import { type CollectionResponse, CreateCollectionBody, type DataSourceListResponse } from "@agora/contracts";

type Item = { dataSourceId: string; nodeId: string | null };
type BodyItem = { dataSourceId: string; nodeId?: string };
export const collectionItems = (items: Item[]): BodyItem[] =>
  items.map((item) =>
    item.nodeId === null
      ? { dataSourceId: item.dataSourceId }
      : { dataSourceId: item.dataSourceId, nodeId: item.nodeId },
  );
export const collectionItemKey = (item: Item) => `${item.dataSourceId}/${item.nodeId ?? ""}`;
export const collectionItemSource = (sources: DataSourceListResponse["dataSources"] | null, id: string) =>
  sources?.find((source) => source.id === id)?.kind;
export function collectionChanges(
  original: CollectionResponse,
  body: { name: string; description: string; items: BodyItem[] },
) {
  const description = original.description ?? "";
  return {
    rename:
      body.name !== original.name || body.description !== description
        ? { name: body.name, description: body.description === description ? undefined : body.description }
        : null,
    items:
      original.canManageContent !== false &&
      JSON.stringify(collectionItems(original.items)) !== JSON.stringify(body.items)
        ? body.items
        : null,
  };
}

// #1409: the groups stay optional; the editor adds them only to a restricted Collection.
export const CollectionForm = CreateCollectionBody.required({
  name: true,
  items: true,
  audience: true,
  description: true,
});
