import { type MeResponse, toPublicId } from "@agora/contracts";
import { type Deps, getMe, type Me } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession } from "../http/middlewares/session.ts";

const toMeDto = (me: Me): MeResponse => ({
  user: { id: toPublicId("user", me.user.id), name: me.user.name, email: me.user.email },
  workspace: me.workspace && {
    id: toPublicId("workspace", me.workspace.id),
    name: me.workspace.name,
    slug: me.workspace.slug,
    role: me.workspace.role,
  },
});

export const meRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps))
    .get("/", async (c) => c.json(toMeDto(await getMe(deps, c.get("viewer"))), 200));
