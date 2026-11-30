import { toPublicId } from "@agora/contracts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { createAgent, findActiveTemplateAgent, findTemplateModel } from "../agents/index.ts";
import { canManageAgents } from "../policy/index.ts";
import { addRoomAgent, openTeamRoom } from "../rooms/index.ts";
import { findOnboarding, recordTeamTemplate } from "./onboarding.repo.ts";
import {
  findTeamTemplate,
  TEAM_TEMPLATES,
  type TeamTemplate,
  type TeamTemplateAgent,
  templateInstructions,
} from "./team-templates.ts";

type TeamDeps = Parameters<typeof createAgent>[0] & Parameters<typeof addRoomAgent>[0];

/** The catalog of team templates, and whether the person may apply one: whether they create agents (#948, #996). */
export async function listTeamTemplates(
  deps: Pick<TeamDeps, "db" | "agentCreators">,
  auth: AuthContext,
): Promise<{ templates: readonly TeamTemplate[]; canCreate: boolean }> {
  const person = await deps.agentCreators.find(deps.db, auth);
  return { templates: TEAM_TEMPLATES, canCreate: person !== undefined && canManageAgents(person) };
}

type CreateTeamError = { code: "template_not_found" } | { code: "forbidden" } | { code: "model_not_supported" };

type TeamAgent = { id: string; name: string };

export type CreatedTeam = {
  agents: TeamAgent[];
  /** The team's Room; `null` for no agents, or when the person cannot put agents in the team's Room that exists. */
  roomId: string | null;
  /** #1410: the template's first tasks, each with the agent it is for, by the name it has now. */
  firstTasks: Array<{ agent: TeamAgent; text: string }>;
};

/** How many names a template agent tries when namesakes hold the first ones (`Guide`, `Guide2`, … `Guide9`). */
const NAME_ATTEMPTS = 9;

/**
 * Launch pack (ADR-0121), #1410 (ADR-0175): one click writes the agents of a template and a Room of the team's own,
 * with the person as its admin and the agents in it, the first one as its lead. Each agent is written by `createAgent`
 * and added by `addRoomAgent`, so Governance (`canManageAgents`), the allowed models, the immutable version 1, the
 * Company it reads (ADR-0170) and the Room's events stay theirs. No model is called.
 *
 * Not one transaction, but recoverable: each step commits on its own and applying again finishes what is missing. The
 * template's identity in the workspace is stable: each agent is found by its template agent, and the Room by its
 * template, whatever their names now, so a namesake is never taken for the team's (the agent gets the next free name)
 * and two clicks at once write one team (the unique indexes of ADR-0175). A team Room someone else administers is left
 * as it is, with `roomId` null; an agent the Room's members could not follow (ADR-0082) stays out of it.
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

  const agents: TeamAgent[] = [];
  let created = 0;
  if (template.agents.length > 0) {
    // ADR-0121, #1410 (founder's rule of 2026-11-13: never GPT-5): the Owner's default, else GPT-6 Luna while on.
    const model = await findTemplateModel(deps, auth);
    const companyDescription = (await findOnboarding(deps.db, auth))?.companyDescription ?? null;
    for (const agent of template.agents) {
      const written = await ensureTemplateAgent(deps, auth, template, agent, { model, companyDescription });
      if (!written.ok) return written;
      agents.push(written.value.agent);
      if (written.value.created) created += 1;
    }
  }

  const room = agents.length === 0 ? null : await joinTeamRoom(deps, auth, template, agents);
  await recordTeamTemplate(deps.db, auth, template.id, deps.clock.now());
  // Counts and the template's id only: the names and the tasks are Room content (ADR-0014).
  deps.logger.info("team template applied", {
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
    template: template.id,
    agents: agents.length,
    agentsCreated: created,
    roomCreated: room?.created ?? false,
    agentsInRoom: room?.agentsInRoom ?? 0,
    suggestedTools: template.suggestedTools.length,
    firstTasks: template.firstTasks.length,
  });
  const byKey = new Map(template.agents.map((agent, index) => [agent.key, agents[index]]));
  const firstTasks = template.firstTasks.flatMap((task) => {
    const agent = byKey.get(task.agentKey);
    return agent ? [{ agent, text: task.text }] : [];
  });
  return ok({ agents, roomId: room?.roomId ?? null, firstTasks });
}

/**
 * #1410 (ADR-0175): the active agent of the workspace written for this template agent, or a new one. A namesake that
 * is not the template's holds its name: the agent takes the next free one. Another click writing it at the same time
 * makes `createAgent` answer `agent_name_taken`, and the next round finds that agent by its template agent.
 */
async function ensureTemplateAgent(
  deps: TeamDeps,
  auth: AuthContext,
  template: TeamTemplate,
  agent: TeamTemplateAgent,
  context: { model: string | null; companyDescription: string | null },
): Promise<Result<{ agent: TeamAgent; created: boolean }, { code: "forbidden" } | { code: "model_not_supported" }>> {
  const templateAgent = `${template.id}.${agent.key}`;
  for (let attempt = 1; attempt <= NAME_ATTEMPTS; attempt += 1) {
    const existing = await findActiveTemplateAgent(deps.db, auth, templateAgent);
    if (existing) return ok({ agent: existing, created: false });
    if (context.model === null) return err({ code: "model_not_supported" });
    const name = attempt === 1 ? agent.name : `${agent.name}${attempt}`;
    const written = await createAgent(
      deps,
      auth,
      {
        name,
        description: agent.description,
        instructions: templateInstructions(agent, context.companyDescription),
        model: context.model,
      },
      // #1409 (ADR-0170): the team's agents read the Company, as every agent a person creates.
      { readsCompanyByDefault: true, templateAgent },
    );
    if (written.ok) return ok({ agent: { id: written.value.id, name }, created: true });
    const { code } = written.error;
    if (code === "forbidden" || code === "model_not_supported") return err({ code });
    if (code !== "agent_name_taken") throw new Error(`A template agent could not be created: ${code}`);
  }
  throw new Error(`No free name for the template agent ${templateAgent}`);
}

/**
 * #1410 (ADR-0175): the team's Room, written on the first click with the first agent as its lead, and each agent in
 * it. `null` when the person cannot open the team's Room or put agents in it: it was written by someone else.
 */
async function joinTeamRoom(
  deps: TeamDeps,
  auth: AuthContext,
  template: TeamTemplate,
  agents: TeamAgent[],
): Promise<{ roomId: string; created: boolean; agentsInRoom: number } | null> {
  if (template.roomName === null) throw new Error(`The template ${template.id} has agents but no Room name`);
  const opened = await openTeamRoom(deps, auth, {
    teamTemplate: template.id,
    name: template.roomName,
    leadAgentId: agents[0]?.id ?? null,
  });
  if (!opened.ok) return null;
  const { roomId, created } = opened.value;
  let agentsInRoom = 0;
  for (const agent of agents) {
    const added = await addRoomAgent(deps, auth, { roomId, eventId: uuidv7(deps.clock.now()), agentId: agent.id });
    if (added.ok) {
      agentsInRoom += 1;
      continue;
    }
    switch (added.error.code) {
      case "agent_already_in_room":
        agentsInRoom += 1;
        break;
      // The team's Room is someone else's: the agents stay in the catalog.
      case "room_not_found":
      case "not_room_admin":
      case "room_archived":
        return null;
      // ADR-0082: an agent whose Collections a member does not read, or one the person does not see, stays out.
      case "members_without_access":
      case "agent_not_found":
      case "agent_archived":
        break;
      case "event_id_conflict":
        throw new Error("A fresh event id conflicted while adding a template agent");
      default:
        return assertNever(added.error);
    }
  }
  return { roomId, created, agentsInRoom };
}

function assertNever(value: never): never {
  throw new Error(`Unexpected refusal: ${JSON.stringify(value)}`);
}
