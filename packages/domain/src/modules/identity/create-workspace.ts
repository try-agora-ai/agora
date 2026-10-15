import { randomBytes } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { dangerouslyFindMembershipOfUser, type WorkspaceView } from "./identity.repo.ts";
import type { Viewer } from "./resolve-viewer.ts";

type CreateWorkspaceError = { code: "workspace_name_required" } | { code: "already_in_workspace" };

/** `"Acme Ltda."` → `"acme-ltda-3f9a1c"`: readable, and unique without asking the database first. */
function slugFor(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  const suffix = randomBytes(3).toString("hex");
  return words ? `${words}-${suffix}` : suffix;
}

/**
 * The first access: the person creates their workspace and becomes its Owner. Belonging to several workspaces
 * is out of scope (#9), so a person who already belongs to one is refused.
 */
export async function createWorkspace(
  deps: Pick<Deps, "db" | "identity" | "logger">,
  viewer: Viewer,
  headers: Headers,
  input: { name: string },
): Promise<Result<WorkspaceView, CreateWorkspaceError>> {
  const name = input.name.trim();
  if (name === "") return err({ code: "workspace_name_required" });
  // A readable refusal; the unique index on workspace_member.user_id is what holds under concurrency.
  if (await dangerouslyFindMembershipOfUser(deps.db, viewer.user.id)) return err({ code: "already_in_workspace" });

  const slug = slugFor(name);
  const { workspaceId } = await deps.identity.createWorkspace(headers, { name, slug });
  deps.logger.info("workspace created", {
    userId: toPublicId("user", viewer.user.id),
    workspaceId: toPublicId("workspace", workspaceId),
  });
  return ok({ id: workspaceId, name, slug });
}
