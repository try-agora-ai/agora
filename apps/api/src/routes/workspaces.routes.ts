import {
  CreateWorkspaceBody,
  fromPublicId,
  toPublicId,
  WorkspaceParam,
  type WorkspaceResponse,
} from "@agora/contracts";
import { createWorkspaceWithOnboarding, type Deps, getWorkspace, type WorkspaceView } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const toWorkspaceDto = (workspace: WorkspaceView): WorkspaceResponse => ({
  id: toPublicId("workspace", workspace.id),
  name: workspace.name,
  slug: workspace.slug,
});

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

export const workspaceRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps))
    .post("/", validate("json", CreateWorkspaceBody), async (c) => {
      // Launch pack (ADR-0121): a workspace created from the web starts its first run.
      const result = await createWorkspaceWithOnboarding(
        { ...deps, logger: c.get("logger") },
        c.get("viewer"),
        c.req.valid("json"),
      );
      if (!result.ok) {
        switch (result.error.code) {
          case "workspace_name_required":
            return problem(c, {
              status: 400,
              code: "validation_failed",
              title: "Invalid request",
              detail: "name: Enter a name for the workspace.",
            });
          case "already_in_workspace":
            return problem(c, {
              status: 409,
              code: "already_in_workspace",
              title: "You already belong to a workspace",
            });
          default:
            return assertNever(result.error);
        }
      }
      return c.json(toWorkspaceDto(result.value), 201);
    })
    .get("/:workspaceId", validate("param", WorkspaceParam), requireWorkspace, async (c) => {
      // The schema already checked the prefix; the conversion cannot fail here.
      const workspaceId = fromPublicId("workspace", c.req.valid("param").workspaceId) ?? "";
      const result = await getWorkspace(deps, c.get("auth"), workspaceId);
      if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
      return c.json(toWorkspaceDto(result.value), 200);
    });
