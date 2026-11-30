import {
  fromPublicId,
  JoinInvitedWorkspaceBody,
  type MeResponse,
  type SignUpState,
  toPublicId,
  type WaitlistResponse,
  type WorkspaceResponse,
} from "@agora/contracts";
import {
  type Deps,
  entryAccess,
  getMe,
  joinInvitedWorkspace,
  joinWaitlist,
  type Me,
  mayCreateSkills,
  signUpStateOf,
} from "@agora/domain";
import { recordSignUp } from "@agora/telemetry";
import { factory } from "../http/factory.ts";
import { requireSession } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

const toSignUpDto = (state: Awaited<ReturnType<typeof signUpStateOf>>): SignUpState => ({
  status: state.status,
  waitlisted: state.waitlisted,
  invitedTo: state.invitedTo.map((each) => ({
    workspaceId: toPublicId("workspace", each.workspaceId),
    workspaceName: each.workspaceName,
  })),
});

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
      const signUp = viewer.auth === null ? toSignUpDto(await signUpStateOf(deps, viewer)) : null;
      return c.json(toMeDto(me, viewer.auth !== null && (await mayCreateSkills(deps, viewer.auth)), signUp), 200);
    })
    // #1074 (ADR-0127): a person without a workspace or a sign-up invite asks the operator for one.
    .post("/waitlist", async (c) => {
      const result = await joinWaitlist({ ...deps, logger: c.get("logger") }, c.get("viewer"));
      if (!result.ok) {
        return problem(c, { status: 409, code: "already_in_workspace", title: "You already belong to a workspace" });
      }
      return c.json({ alreadyWaiting: result.value.alreadyWaiting } satisfies WaitlistResponse, 200);
    })
    // #1413 (ADR-0173): a person a member invited joins that workspace without the invite's link.
    .post("/join", validate("json", JoinInvitedWorkspaceBody), async (c) => {
      // The schema already checked the prefix; the conversion cannot fail here.
      const workspaceId = fromPublicId("workspace", c.req.valid("json").workspaceId) ?? "";
      const result = await joinInvitedWorkspace(
        { ...deps, logger: c.get("logger") },
        c.get("viewer"),
        { workspaceId },
        entryAccess,
      );
      if (!result.ok) {
        switch (result.error.code) {
          case "workspace_not_found":
            return problem(c, { status: 404, code: "not_found", title: "Not found" });
          case "email_unverified":
            return problem(c, {
              status: 403,
              code: "email_unverified",
              title: "Confirm your email address",
              detail: "Sign in with a sign-in link sent to this address to confirm it, then join the workspace.",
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
      recordSignUp("invite");
      const workspace = result.value;
      return c.json(
        {
          id: toPublicId("workspace", workspace.id),
          name: workspace.name,
          slug: workspace.slug,
        } satisfies WorkspaceResponse,
        200,
      );
    });
