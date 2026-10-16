import { type AuthContext, type Deps, resolveViewer, type Viewer } from "@agora/domain";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../factory.ts";
import { problem } from "../problem.ts";

type SessionEnv = AppEnv & { Variables: { viewer: Viewer } };
export type WorkspaceEnv = SessionEnv & { Variables: { auth: AuthContext } };

/**
 * The boundary of every authenticated sub-app: no valid session, 401. A route behind it reads the person from
 * `c.get("viewer")`; there is no other way to learn who is calling.
 */
export const requireSession = (deps: Pick<Deps, "db" | "identity">) =>
  createMiddleware<SessionEnv>(async (c, next) => {
    const viewer = await resolveViewer(deps, c.req.raw.headers);
    if (!viewer) return problem(c, { status: 401, code: "unauthorized", title: "Sign in to continue" });
    c.set("viewer", viewer);
    await next();
  });

/**
 * For routes on workspace data, after `requireSession`: sets `auth`, the session's workspace already checked
 * against workspace_member. Every query of the route takes it, and the repositories filter by it.
 */
export const requireWorkspace = createMiddleware<WorkspaceEnv>(async (c, next) => {
  const { auth } = c.get("viewer");
  if (!auth) {
    return problem(c, { status: 403, code: "workspace_required", title: "Create a workspace to continue" });
  }
  c.set("auth", auth);
  await next();
});
