/** An item of a Collection linked to the Room: a whole data source (`nodeId` null), or a node chosen in it. */
export type RoomSearchItem = { collectionId: string; dataSourceId: string; nodeId: string | null };

/**
 * #307, G2: the Room's Collections that cover a chunk, by the same rule as the slices its search sent the Core (ADR-0042):
 * an item covers it when it is the chunk's whole data source, or a node its document descends from, itself included.
 * Sorted, each once.
 */
export function collectionsCovering(
  hit: { dataSourceId: string; parents: string[] },
  items: RoomSearchItem[],
): string[] {
  const covering = items.filter(
    (item) => item.dataSourceId === hit.dataSourceId && (item.nodeId === null || hit.parents.includes(item.nodeId)),
  );
  return [...new Set(covering.map((item) => item.collectionId))].sort();
}
