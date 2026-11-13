import { toPublicId } from "@agora/contracts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { createAgent, findActiveAgentIdByName, listAllowedModels } from "../agents/index.ts";
import { canManageAgents } from "../policy/index.ts";
import { addRoomAgent, findDefaultRoomId } from "../rooms/index.ts";
import { findOnboarding, recordTeamTemplate } from "./onboarding.repo.ts";
import { findTeamTemplate, TEAM_TEMPLATES, type TeamTemplate, templateInstructions } from "./team-templates.ts";

type TeamDeps = Parameters<typeof createAgent>[0] & Parameters<typeof addRoomAgent>[0];

/**
 * The model of the agents Agora writes: the workspace's default for new agents (#950) when the Owner chose one, else
 * GPT-6 Luna while the workspace leaves it on (founder's rule of 2026-11-13: never GPT-5).
 */
export const TEMPLATE_FALLBACK_MODEL = "gpt-6-luna";

/** The catalog of team templates, and whether the person may apply one: whether they create agents (#948, #996). */
export async function listTeamTemplates(
  deps: Pick<TeamDeps, "db" | "agentCreators">,
  auth: AuthContext,
): Promise<{ templates: readonly TeamTemplate[]; canCreate: boolean }> {
  const person = await deps.agentCreators.find(deps.db, auth);
  return { templates: TEAM_TEMPLATES, canCreate: person !== undefined && canManageAgents(person) };
}

type CreateTeamError = { code: "template_not_found" } | { code: "forbidden" } | { code: "model_not_supported" };

export type CreatedTeam = {
  agents: Array<{ id: string; name: string }>;
  /** The default Room the agents were put in; `null` when there is none or the person is not its admin. */
  roomId: string | null;
};

/**
 * Launch pack (ADR-0117): one click writes the agents of a template and puts them in the default Room. Each agent is
 * written by `createAgent` and added by `addRoomAgent`, so Governance (`canManageAgents`), the allowed models, the
 * immutable version 1 and the Room's events stay theirs. No model is called.
 *
 * Not one transaction: each agent commits on its own. Applying again resumes: an agent of the template already written
 * (same name, active) is found and kept, and one already in the Room stays as it is; the name's unique index keeps
 * two clicks at once from writing two. Putting them in the Room is best effort: a person who is not its admin keeps
 * the agents in the catalog, with `roomId` null.
 */
export async function createTeamFromTemplate(
  deps: TeamDeps,
  auth: AuthContext,
  input: { templateId: string },
): Promise<Result<CreatedTeam, CreateTeamError>> {
  const template = findTeamTemplate(input.templateId);
  if (!template) return err({ code: "template_not_found" });
  const person = await deps.agentCreators.find(deps.db, auth);
  if (!person || !canManageAgents(person)) return err({ code: "forbidden" });

  const agents: CreatedTeam["agents"] = [];
  if (template.agents.length > 0) {
    const { models, defaultModelId } = await listAllowedModels(deps, auth);
    const model =
      defaultModelId ?? (models.some((m) => m.id === TEMPLATE_FALLBACK_MODEL) ? TEMPLATE_FALLBACK_MODEL : null);
    if (model === null) return err({ code: "model_not_supported" });
    const companyDescription = (await findOnboarding(deps.db, auth))?.companyDescription ?? null;
    for (const agent of template.agents) {
      const created = await createAgent(deps, auth, {
        name: agent.name,
        description: agent.description,
        instructions: templateInstructions(agent, companyDescription),
        model,
      });
      if (created.ok) {
        agents.push({ id: created.value.id, name: agent.name });
        continue;
      }
      const { code } = created.error;
      if (code === "forbidden" || code === "model_not_supported") return err({ code });
      // Written by an earlier click, or an agent of the workspace already had the name: it is the team's.
      const existing =
        created.error.code === "agent_name_taken"
          ? await findActiveAgentIdByName(deps.db, auth, agent.name)
          : undefined;
      if (existing === undefined) throw new Error(`A template agent could not be created: ${created.error.code}`);
      agents.push({ id: existing, name: agent.name });
    }
  }

  const roomId = agents.length === 0 ? null : await joinDefaultRoom(deps, auth, agents);
  await recordTeamTemplate(deps.db, auth, template.id, deps.clock.now());
  deps.logger.info("team template applied", {
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
    template: template.id,
    agents: agents.length,
    inDefaultRoom: roomId !== null,
  });
  return ok({ agents, roomId });
}

/** Each agent into the default Room; the Room's id once all are in, `null` when the person cannot put them there. */
async function joinDefaultRoom(
  deps: TeamDeps,
  auth: AuthContext,
  agents: CreatedTeam["agents"],
): Promise<string | null> {
  const roomId = await findDefaultRoomId(deps.db, auth);
  if (roomId === undefined) return null;
  for (const agent of agents) {
    const added = await addRoomAgent(deps, auth, {
      roomId,
      eventId: uuidv7(deps.clock.now()),
      agentId: agent.id,
    });
    if (!added.ok && added.error.code !== "agent_already_in_room") return null;
  }
  return roomId;
}
