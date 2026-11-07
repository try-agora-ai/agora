import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { ok } from "../../platform/result.ts";
import { createWorkspace, type Viewer } from "../identity/index.ts";
import { startDefaultRoom } from "../rooms/index.ts";
import { startCompanyCollection } from "./start-company-collection.ts";

/** #909: workspace, Owner, Company and General commit together (ADR-0029, ADR-0047). */
export async function createWorkspaceWithDefaultRoom(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  viewer: { user: Pick<Viewer["user"], "id"> },
  input: { name: string },
) {
  const created = await createWorkspace(deps, viewer, input, async (tx, auth) => {
    await startCompanyCollection(tx, auth, deps.clock.now());
    return startDefaultRoom(tx, deps, auth);
  });
  if (!created.ok) return created;
  deps.logger.info("default room created", {
    roomId: toPublicId("room", created.value.started),
    workspaceId: toPublicId("workspace", created.value.workspace.id),
  });
  return ok(created.value.workspace);
}
