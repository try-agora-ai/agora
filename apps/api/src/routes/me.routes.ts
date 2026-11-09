import { type MeResponse, toPublicId } from "@agora/contracts";
import { type Deps, getMe, type Me, mayCreateSkills } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession } from "../http/middlewares/session.ts";

const toMeDto = (me: Me, canCreateSkills: boolean): MeResponse => ({
  user: { id: toPublicId("user", me.user.id), name: me.user.name, email: me.user.email },
  workspace: me.workspace && {
    id: toPublicId("workspace", me.workspace.id),
    name: me.workspace.name,
    slug: me.workspace.slug,
    role: me.workspace.role,
    canCreateSkills,
  },
});

export const meRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps))
    // "" and "/" route the same under "/me"; "" leaves no equivalent mutant (as governance.routes.ts).
    .get("", async (c) => {
      const viewer = c.get("viewer");
      const me = await getMe(deps, viewer);
      return c.json(toMeDto(me, viewer.auth !== null && (await mayCreateSkills(deps, viewer.auth))), 200);
    });
