import {
  CreateWorkspaceBody,
  fromPublicId,
  toPublicId,
  WorkspaceParam,
  type WorkspaceResponse,
} from "@agora/contracts";
import { createWorkspaceWithOnboarding, type Deps, getWorkspace, type WorkspaceView } from "@agora/domain";
import { recordCreditEntries, recordPlanTransition, recordSignUp, recordSignUpRefusal } from "@agora/telemetry";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { signUpRefusal } from "./signup.problems.ts";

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
        // nginx sets X-Real-IP from the connection; X-Forwarded-For can be written by the client (as Better Auth reads).
        { clientIp: c.req.header("x-real-ip") },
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
          // #1074 (ADR-0127): sign-up by invitation. The web shows the waitlist instead of the form.
          case "signup_invite_required":
          case "signup_invite_expired":
          case "signup_invite_revoked":
          case "email_unverified":
          case "workspace_invite_pending":
          case "trial_already_used":
            recordSignUpRefusal(result.error.code);
            return problem(c, { status: 403, ...signUpRefusal(result.error.code) });
          // #1413 (ADR-0173): the daily limits of open sign-up.
          case "signup_rate_limited":
            recordSignUpRefusal("rate_limited");
            return problem(c, {
              status: 429,
              code: "rate_limited",
              title: "Too many new workspaces from this network today",
              detail: "Try again tomorrow, or ask a teammate to invite you to their workspace.",
            });
          case "signup_budget_exhausted":
            recordSignUpRefusal("budget_exhausted");
            return problem(c, {
              status: 429,
              code: "rate_limited",
              title: "New workspaces are paused for today",
              detail: "We have reached today's limit of new workspaces. Try again tomorrow.",
            });
          default:
            return assertNever(result.error);
        }
      }
      recordSignUp("new");
      // #1352 (ADR-0157): the workspace's Trial, in the counters of plan transitions and ledger entries.
      recordCreditEntries(result.value.trial.entries);
      if (result.value.trial.statusChange) recordPlanTransition("system", result.value.trial.statusChange.to);
      return c.json(toWorkspaceDto(result.value), 201);
    })
    .get("/:workspaceId", validate("param", WorkspaceParam), requireWorkspace, async (c) => {
      // The schema already checked the prefix; the conversion cannot fail here.
      const workspaceId = fromPublicId("workspace", c.req.valid("param").workspaceId) ?? "";
      const result = await getWorkspace(deps, c.get("auth"), workspaceId);
      if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
      return c.json(toWorkspaceDto(result.value), 200);
    });
