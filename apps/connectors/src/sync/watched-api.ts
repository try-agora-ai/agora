import type { Deps } from "../deps.ts";
import { type ConnectorRow, findConnector } from "./sync.repo.ts";

/**
 * #316: thrown in place of a call to Notion or Drive once the work that asked for it is no longer the connector's: the
 * Connection was removed, or a newer sync or read took it. The caller answers as for a newer sync, `superseded`.
 */
export class ConnectorMoved extends Error {
  constructor() {
    super("The connector is no longer the one this work was reading for");
  }
}

/** Whose work a read is: `still` says whether the connector, as it is now (undefined once removed), is still its own. */
export type ReadOwner = { workspaceId: string; connectorId: string; still: (now: ConnectorRow) => boolean };

/** The read of the sync `syncId`, while the connector is not removed and no newer selection took it. */
export const syncRead = (sync: { workspaceId: string; connectorId: string; syncId: string }): ReadOwner => ({
  workspaceId: sync.workspaceId,
  connectorId: sync.connectorId,
  still: (now) => now.syncId === sync.syncId,
});

/** A read while the connector is not removed: one an Owner asked for, of the roots or under a node, or a sweep. */
export const connectionRead = (row: ConnectorRow): ReadOwner => ({
  workspaceId: row.workspaceId,
  connectorId: row.id,
  still: () => true,
});

/**
 * #316: the provider's API, each call made only after the connector's row says the read is still its owner's. Checking
 * between steps is not enough: a page's blocks, or a folder's children, take many calls, and none of them may leave
 * once the removal answered. The check is a read of the row, without a lock (no transaction stays open across a call
 * to the provider); a call already sent when the removal commits ends, and what it brought is not written, for every
 * write holds the sync as the connector's first (#293).
 */
export function watched<Api extends object>(deps: Pick<Deps, "db">, owner: ReadOwner, api: Api): Api {
  return new Proxy(api, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        const now = await findConnector(deps.db, owner.workspaceId, owner.connectorId);
        if (now === undefined || !owner.still(now)) throw new ConnectorMoved();
        return value.apply(target, args);
      };
    },
  });
}
