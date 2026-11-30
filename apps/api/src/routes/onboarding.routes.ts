import {
  CompanyStepBody,
  type CreatedTeamResponse,
  type OnboardingResponse,
  PlanStepBody,
  type TeamTemplateListResponse,
  TeamTemplateParam,
  toPublicId,
} from "@agora/contracts";
import {
  answerCompanyStep,
  type CreatedTeam,
  createTeamFromTemplate,
  type Deps,
  dismissChecklist,
  finishInviteStep,
  finishKnowledgeStep,
  finishPlanStep,
  getOnboarding,
  listTeamTemplates,
  type OnboardingView,
  type TeamTemplate,
  withAgentLibrary,
} from "@agora/domain";
import { recordOnboardingStep } from "@agora/telemetry";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const toOnboardingDto = (view: OnboardingView): OnboardingResponse => ({
  step: view.step,
  companyDescription: view.companyDescription,
  companyArea: view.companyArea,
  teamTemplate: view.teamTemplate,
  landingRoomId: view.landingRoomId === null ? null : toPublicId("room", view.landingRoomId),
  checklist: {
    dismissed: view.checklist.dismissed,
    items: view.checklist.items.map((item) => ({ id: item.id, done: item.done })),
  },
});

const toTemplateDto = (template: TeamTemplate): TeamTemplateListResponse["templates"][number] => ({
  id: template.id,
  name: template.name,
  description: template.description,
  icon: template.icon,
  agents: template.agents.map((agent) => ({ name: agent.name, description: agent.description, icon: agent.icon })),
  roomName: template.roomName,
  suggestedTools: [...template.suggestedTools],
  firstTasks: template.firstTasks.map((task) => ({
    agent: template.agents.find((agent) => agent.key === task.agentKey)?.name ?? "",
    text: task.text,
  })),
});

const toCreatedTeamDto = (team: CreatedTeam): CreatedTeamResponse => ({
  agents: team.agents.map((agent) => ({
    id: toPublicId("agent", agent.id),
    name: agent.name,
    inRoom: agent.inRoom,
  })),
  roomId: team.roomId === null ? null : toPublicId("room", team.roomId),
  firstTasks: team.firstTasks.map((task) => ({
    agent: { id: toPublicId("agent", task.agent.id), name: task.agent.name },
    text: task.text,
  })),
});

/** A person other than an Owner, or a workspace from before the first run, has no onboarding: 404, as for anyone. */
const notFound = (c: Context) => problem(c, { status: 404, code: "not_found", title: "Not found" });

type Step = Parameters<typeof recordOnboardingStep>[0];
type Read = Awaited<ReturnType<typeof getOnboarding>>;

/**
 * The state the change leaves; #1412 (ADR-0172): a step left counts as done or skipped, by what the workspace's data
 * says the Owner did (`doneBy`), never by what they wrote.
 */
const answer = (c: Context, result: Read, step?: { name: Step; doneBy: (view: OnboardingView) => boolean }) => {
  if (!result.ok) return notFound(c);
  if (step) recordOnboardingStep(step.name, step.doneBy(result.value) ? "done" : "skipped");
  return c.json(toOnboardingDto(result.value), 200);
};

const checked = (view: OnboardingView, ...ids: OnboardingView["checklist"]["items"][number]["id"][]) =>
  view.checklist.items.some((item) => ids.includes(item.id) && item.done);

/** Launch pack (ADR-0121): the first run of a new workspace and its checklist, for its Owner. */
export const onboardingRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("", async (c) => answer(c, await getOnboarding(deps, c.get("auth"))))
    .put("/company", validate("json", CompanyStepBody), async (c) => {
      const body = c.req.valid("json");
      const answered = await answerCompanyStep({ ...deps, logger: c.get("logger") }, c.get("auth"), body);
      const done = body.description !== null || (body.area ?? null) !== null;
      return answer(c, answered, { name: "company", doneBy: () => done });
    })
    // #1412 (ADR-0172): left with a file in the Company, a knowledge Connection or a Tool, the step was done.
    .post("/knowledge/done", async (c) =>
      answer(c, await finishKnowledgeStep({ ...deps, logger: c.get("logger") }, c.get("auth")), {
        name: "knowledge",
        doneBy: (view) => checked(view, "knowledge", "tool"),
      }),
    )
    .post("/invite/done", async (c) =>
      answer(c, await finishInviteStep({ ...deps, logger: c.get("logger") }, c.get("auth")), {
        name: "invite",
        doneBy: (view) => checked(view, "invite"),
      }),
    )
    // #1412 (ADR-0172): the plan step left, on the Trial (skipped) or after the checkout (done); the plan is the
    // webhook's.
    .post("/plan/done", validate("json", PlanStepBody), async (c) => {
      const { choice } = c.req.valid("json");
      return answer(c, await finishPlanStep({ ...deps, logger: c.get("logger") }, c.get("auth")), {
        name: "plan",
        doneBy: () => choice === "checkout",
      });
    })
    .post("/checklist/dismiss", async (c) =>
      answer(c, await dismissChecklist({ ...deps, logger: c.get("logger") }, c.get("auth"))),
    );

/** Launch pack (ADR-0121): the ready teams, applied in one click by whoever creates agents (#948, #996). */
export const teamTemplateRoutes = (base: Deps) => {
  const deps = withAgentLibrary(base);
  return factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("", async (c) => {
      const { templates, canCreate } = await listTeamTemplates(deps, c.get("auth"));
      return c.json({ templates: templates.map(toTemplateDto), canCreate } satisfies TeamTemplateListResponse, 200);
    })
    .post("/:templateId/team", validate("param", TeamTemplateParam), async (c) => {
      const { templateId } = c.req.valid("param");
      const result = await createTeamFromTemplate({ ...deps, logger: c.get("logger") }, c.get("auth"), { templateId });
      if (result.ok) {
        // #1412 (ADR-0172): "Start from scratch" is the team step skipped.
        recordOnboardingStep("team", templateId === "scratch" ? "skipped" : "done");
        return c.json(toCreatedTeamDto(result.value), 201);
      }
      switch (result.error.code) {
        case "template_not_found":
          return notFound(c);
        // The person is in the workspace and sees the catalog: 403, as `POST /agents` (#16).
        case "forbidden":
          return problem(c, {
            status: 403,
            code: "forbidden",
            title: "Only Owners, and people they allow, manage agents",
            detail: "Ask an Owner of the workspace.",
          });
        case "model_not_supported":
          return problem(c, {
            status: 400,
            code: "model_not_supported",
            title: "No model is available for new agents",
            detail: "Ask an Owner to choose a default model in Manage → Models.",
          });
        default:
          return assertNever(result.error);
      }
    });
};

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};
