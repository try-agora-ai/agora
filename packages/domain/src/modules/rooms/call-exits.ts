import type { WorkspaceScope } from "../../platform/auth-context.ts";

/**
 * #1268: after the commit, a person who stopped being an active member of Rooms (removed, gone of their own will or
 * suspended) is taken out of the ongoing call of each of them. The calls module keeps the calls, and imports this one,
 * so this one cannot import it back (ADR-0047): it hands it in on the dependencies (`withCallExits`).
 */
export type CallExits = (scope: WorkspaceScope, input: { userId: string; roomIds: readonly string[] }) => Promise<void>;
