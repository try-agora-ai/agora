import {
  CompanyStepBody,
  type CreatedTeamResponse,
  type OnboardingResponse,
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
  getOnboarding,
  listTeamTemplates,
  type OnboardingView,
  type TeamTemplate,
  withAgentLibrary,
} from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const toOnboardingDto = (view: OnboardingView): OnboardingResponse => ({
  step: view.step,
  companyDescription: view.companyDescription,
  teamTemplate: view.teamTemplate,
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

const answer = (c: Context, result: Awaited<ReturnType<typeof getOnboarding>>) =>
  result.ok ? c.json(toOnboardingDto(result.value), 200) : notFound(c);

/** Launch pack (ADR-0121): the first run of a new workspace and its checklist, for its Owner. */
export const onboardingRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("", async (c) => answer(c, await getOnboarding(deps, c.get("auth"))))
    .put("/company", validate("json", CompanyStepBody), async (c) =>
      answer(
        c,
        await answerCompanyStep({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          description: c.req.valid("json").description,
        }),
      ),
    )
    .post("/invite/done", async (c) =>
      answer(c, await finishInviteStep({ ...deps, logger: c.get("logger") }, c.get("auth"))),
    )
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
      const result = await createTeamFromTemplate({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        templateId: c.req.valid("param").templateId,
      });
      if (result.ok) return c.json(toCreatedTeamDto(result.value), 201);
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
