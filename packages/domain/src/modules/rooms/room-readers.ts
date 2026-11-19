import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { findActiveRole } from "../identity/index.ts";
import type { RoomKind } from "../policy/index.ts";
import { decideRoomAccess } from "./require-room-access.ts";
import type { RoomEvent } from "./room-event.ts";
import { type ReadableCollections, roomEventViews, type ToolAccountLabels } from "./room-event-view.ts";
import { type RoomLiveState, readRoomLiveState } from "./room-live.ts";
import { findRoomWithMemberships, listEvents, type Membership, type RoomView } from "./rooms.repo.ts";

/** How many events one read of the log brings; a longer replay takes several reads, and a shorter page is the end. */
export const ROOM_PAGE = 200;

export type RoomFollowEnd = "not_a_member" | "suspended";

/**
 * What one read of the log gives one follow: the events it may receive and, when it must stop, why. `reading` is an
 * Owner who reads the Room without being a member of it (#21).
 */
type RoomPage = { events: RoomEvent[]; ended?: RoomFollowEnd; reading: boolean };

type LivePage = { state: RoomLiveState; ended?: RoomFollowEnd; reading: boolean };
type LiveDeps = Pick<Deps, "db" | "redis" | "clock" | "logger">;

type ReadDeps = Pick<Deps, "db" | "logger"> & {
  toolAccountLabels?: ToolAccountLabels;
  readableCollections?: ReadableCollections;
};

/**
 * The readers of the Rooms followed on this instance (#517): the follows of a Room that ask for the page after the
 * same seq at the same time share one read of it, in one transaction, instead of one each. A follow at another seq (a
 * replay, or one that fell behind) reads on its own, the same way.
 */
export type RoomReaders = {
  read(deps: ReadDeps, auth: AuthContext, input: { roomId: string; after: number }): Promise<RoomPage>;
  /** Unchanged lists need no access read; an Owner reader asks for it even when nothing changed. */
  readLive(
    deps: LiveDeps,
    auth: AuthContext,
    roomId: string,
    needsAccess?: (state: RoomLiveState) => boolean,
  ): Promise<LivePage>;
};

type Asking = {
  deps: ReadDeps;
  auth: AuthContext;
  resolve: (page: RoomPage) => void;
  reject: (error: unknown) => void;
};

/** The follows that asked for the page after the same seq of a Room, before its read started. */
type Together = { roomId: string; after: number; asking: Asking[] };

type LiveAsking = {
  needsAccess: ((state: RoomLiveState) => boolean) | undefined;
  deps: LiveDeps;
  auth: AuthContext;
  resolve: (page: LivePage) => void;
  reject: (error: unknown) => void;
};

type RoomFacts =
  | {
      room: RoomView;
      memberships: Map<string, Membership>;
      lastSeq: number;
      archived: boolean;
      isDefault: boolean;
      kind: RoomKind;
    }
  | undefined;

export function createRoomReaders(): RoomReaders {
  const waiting = new Map<string, Together>();
  const liveWaiting = new Map<string, LiveAsking[]>();

  async function readLiveTogether(roomId: string, asking: LiveAsking[]): Promise<void> {
    const [first] = asking;
    if (!first) return;
    try {
      // No Valkey I/O inside the Postgres transaction; access is read afresh after the ephemeral state.
      const state = await readRoomLiveState(first.deps, roomId);
      // Unchanged lists are not delivered, so members need no new permission read for them (ADR-0025).
      const changed = asking.filter((one) => one.needsAccess?.(state) ?? true);
      for (const one of asking) if (!changed.includes(one)) one.resolve({ state, reading: false });
      if (changed.length === 0) return;
      const pages = await first.deps.db.transaction(
        async (tx) => {
          const found = await findRoomWithMemberships(tx, first.auth, roomId, [
            ...new Set(changed.map((one) => one.auth.userId)),
          ]);
          const pages: LivePage[] = [];
          for (const one of changed) {
            const { ended, reading } = await pageFor(tx, one, roomId, found, []);
            pages.push({ state: ended ? { present: [], typing: [] } : state, reading, ...(ended ? { ended } : {}) });
          }
          return pages;
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
      changed.forEach((one, i) => {
        const page = pages[i];
        if (page) one.resolve(page);
      });
    } catch (error) {
      for (const one of asking) one.reject(error);
    }
  }

  /** One person's page, decided by the policy on their own facts, read in the same snapshot as the events. */
  async function pageFor(
    tx: Tx,
    one: Pick<Asking, "deps" | "auth">,
    roomId: string,
    found: RoomFacts,
    events: RoomEvent[],
  ): Promise<RoomPage> {
    const membership = found?.memberships.get(one.auth.userId) ?? null;
    // Only someone outside the Room needs the role, as in requireRoomAccess: an Owner who reads it is rare.
    const workspaceRole = found && membership === null ? await findActiveRole(tx, one.auth, one.auth.userId) : null;
    const allowed =
      found && decideRoomAccess(one.deps.logger, one.auth, roomId, { ...found, membership, workspaceRole });
    if (!allowed?.ok) {
      // #304 (#3, E5): a suspension commits with its `member.suspended`, so this snapshot, which no longer reads the
      // Room, holds it, and the stream ends before it.
      return { events: [], ended: membership?.status === "suspended" ? "suspended" : "not_a_member", reading: false };
    }
    const reading = membership === null;
    // #304 (#3, E5): the person's own `member.suspended` ends the stream where it is, whatever their status now: a
    // return committed before this page was read must not deliver what was written while suspended.
    const cut = events.findIndex(
      (event) => event.type === "member.suspended" && event.payload.userId === one.auth.userId,
    );
    // ADR-0047: account labels depend on this person's Tool access in the same snapshot, after their visibility cut.
    const visible = await roomEventViews(
      tx,
      one.auth,
      roomId,
      cut === -1 ? events : events.slice(0, cut),
      one.deps.toolAccountLabels,
      one.deps.readableCollections,
    );
    return cut === -1 ? { events: visible, reading } : { events: visible, ended: "suspended", reading };
  }

  async function readTogether(roomId: string, after: number, asking: Asking[]): Promise<void> {
    const [first] = asking;
    if (!first) return;
    try {
      // The check and the page share one snapshot, for every person: a removal commits together with its
      // `member.removed`, so a page read while the person is still a member holds nothing written after it.
      const pages = await first.deps.db.transaction(
        async (tx) => {
          const userIds = [...new Set(asking.map((one) => one.auth.userId))];
          // Everyone here asked with this workspace: it is part of the key they were put together by.
          const found = await findRoomWithMemberships(tx, first.auth, roomId, userIds);
          const events = found ? await listEvents(tx, first.auth, { roomId, after, limit: ROOM_PAGE }) : [];
          const pages: RoomPage[] = [];
          for (const one of asking) pages.push(await pageFor(tx, one, roomId, found, events));
          return pages;
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
      // The source of the streams served by each read of a Room; a count, without the Room or the workspace.
      first.deps.logger.info("room page read", { streams: asking.length });
      asking.forEach((one, i) => {
        const page = pages[i];
        if (page) one.resolve(page);
      });
    } catch (error) {
      for (const one of asking) one.reject(error);
    }
  }

  return {
    readLive(deps, auth, roomId, needsAccess) {
      // Never share a snapshot across workspaces, nor keep access or state after this group of checks.
      const key = `${auth.workspaceId}:${roomId}`;
      let asking = liveWaiting.get(key);
      if (!asking) {
        const created: LiveAsking[] = [];
        asking = created;
        liveWaiting.set(key, created);
        queueMicrotask(() => {
          liveWaiting.delete(key);
          void readLiveTogether(roomId, created);
        });
      }
      const page = Promise.withResolvers<LivePage>();
      asking.push({ deps, auth, needsAccess, resolve: page.resolve, reject: page.reject });
      return page.promise;
    },
    read(deps, auth, input) {
      // The workspace is part of the key: a follow of one workspace never joins the read of another's.
      const key = `${auth.workspaceId}:${input.roomId}:${input.after}`;
      let together = waiting.get(key);
      if (!together) {
        const created: Together = { roomId: input.roomId, after: input.after, asking: [] };
        together = created;
        waiting.set(key, created);
        // A notice reaches every follow of the Room in one turn (the Redis listeners of a channel run in one loop),
        // and each asks before its first await; the read starts once they all have.
        queueMicrotask(() => {
          waiting.delete(key);
          void readTogether(created.roomId, created.after, created.asking);
        });
      }
      const page = Promise.withResolvers<RoomPage>();
      together.asking.push({ deps, auth, resolve: page.resolve, reject: page.reject });
      return page.promise;
    },
  };
}
