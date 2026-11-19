import { type MeResponse, type SignUpState, toPublicId, type WaitlistResponse } from "@agora/contracts";
import { type Deps, getMe, joinWaitlist, type Me, mayCreateSkills, signUpStateOf } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";

const toMeDto = (me: Me, canCreateSkills: boolean, signUp: SignUpState | null): MeResponse => ({
  user: {
    id: toPublicId("user", me.user.id),
    name: me.user.name,
    email: me.user.email,
    photoVersion: me.user.photoVersion,
  },
  ...(signUp && { signUp }),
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
      // #1074: only a person without a workspace has a sign-up to decide.
      const signUp = viewer.auth === null ? await signUpStateOf(deps, viewer) : null;
      return c.json(toMeDto(me, viewer.auth !== null && (await mayCreateSkills(deps, viewer.auth)), signUp), 200);
    })
    // #1074 (ADR-0127): a person without a workspace or a sign-up invite asks the operator for one.
    .post("/waitlist", async (c) => {
      const result = await joinWaitlist({ ...deps, logger: c.get("logger") }, c.get("viewer"));
      if (!result.ok) {
        return problem(c, { status: 409, code: "already_in_workspace", title: "You already belong to a workspace" });
      }
      return c.json({ alreadyWaiting: result.value.alreadyWaiting } satisfies WaitlistResponse, 200);
    });
