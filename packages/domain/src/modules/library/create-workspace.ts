import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { ok } from "../../platform/result.ts";
import { createWorkspace, type Viewer } from "../identity/index.ts";
import type { SignUpMode } from "../policy/index.ts";
import { startDefaultRoom } from "../rooms/index.ts";
import { startCompanyCollection } from "./start-company-collection.ts";

/**
 * #909: workspace, Owner, Company and General commit together (ADR-0029, ADR-0047). ADR-0121: `alsoStart` writes in
 * the same transaction what a module above this one starts with the workspace, as the first-run setup.
 */
export async function createWorkspaceWithDefaultRoom(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  viewer: { user: Pick<Viewer["user"], "id"> },
  input: { name: string },
  alsoStart?: (tx: Tx, auth: AuthContext) => Promise<void>,
  signUp?: SignUpMode,
) {
  const created = await createWorkspace(
    deps,
    viewer,
    input,
    async (tx, auth) => {
      await startCompanyCollection(tx, auth, deps.clock.now());
      const roomId = await startDefaultRoom(tx, deps, auth);
      await alsoStart?.(tx, auth);
      return roomId;
    },
    signUp,
  );
  if (!created.ok) return created;
  deps.logger.info("default room created", {
    roomId: toPublicId("room", created.value.started),
    workspaceId: toPublicId("workspace", created.value.workspace.id),
  });
  return ok(created.value.workspace);
}
