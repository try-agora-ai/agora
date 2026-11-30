import { toPublicId } from "@agora/contracts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import {
  createAgent,
  findActiveAgentNamesStartingWith,
  findActiveTemplateAgent,
  findTemplateModel,
  getAgent,
} from "../agents/index.ts";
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
import { type WelcomeDeps, welcomeToTeamRoom } from "./welcome.ts";

type TeamDeps = Parameters<typeof createAgent>[0] & Parameters<typeof addRoomAgent>[0] & WelcomeDeps;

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
  /**
   * The team's agents the person sees (#945), by the name each has now; `inRoom` says whether it is in the team's Room,
   * so a team left half done shows it, and applying again finishes it.
   */
  agents: Array<TeamAgent & { inRoom: boolean }>;
  /** The team's Room; `null` for no agents, or when the person cannot put agents in the team's Room that exists. */
  roomId: string | null;
  /** #1410: the template's first tasks, each with the agent it is for, by the name it has now. */
  firstTasks: Array<{ agent: TeamAgent; text: string }>;
};

/** How many times a template agent is tried again when another click takes the name it chose at the same time. */
const NAME_RACES = 5;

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

  // The team's agents in the template's order; `null` for one that exists but the person does not see (#945).
  const team: Array<TeamAgent | null> = [];
  let created = 0;
  if (template.agents.length > 0) {
    // ADR-0121, #1410 (founder's rule of 2026-11-13: never GPT-5): the Owner's default, else GPT-6 Luna while on.
    const model = await findTemplateModel(deps, auth);
    const companyDescription = (await findOnboarding(deps.db, auth))?.companyDescription ?? null;
    for (const agent of template.agents) {
      const written = await ensureTemplateAgent(deps, auth, template, agent, { model, companyDescription });
      if (!written.ok) return written;
      team.push(written.value.agent);
      if (written.value.created) created += 1;
    }
  }
  const seen = team.filter((agent): agent is TeamAgent => agent !== null);

  const room = seen.length === 0 ? null : await joinTeamRoom(deps, auth, template, seen);
  await recordTeamTemplate(deps.db, auth, template.id, deps.clock.now());
  // #1411 (ADR-0171): the team's lead greets whoever made the Room, once; applying again greets nobody new.
  if (room !== null && room.enteredAt !== null) {
    await welcomeToTeamRoom(deps, auth, { roomId: room.roomId, userId: auth.userId, triggerSeq: room.enteredAt });
  }
  // Counts and the template's id only: the names and the tasks are Room content (ADR-0014).
  deps.logger.info("team template applied", {
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
    template: template.id,
    agents: seen.length,
    agentsHidden: team.length - seen.length,
    agentsCreated: created,
    roomCreated: room?.created ?? false,
    agentsInRoom: room?.inRoom.size ?? 0,
    suggestedTools: template.suggestedTools.length,
    firstTasks: template.firstTasks.length,
  });
  // A task for an agent the person does not see is left out with the agent.
  const byKey = new Map(template.agents.map((agent, index) => [agent.key, team[index] ?? null]));
  const firstTasks = template.firstTasks.flatMap((task) => {
    const agent = byKey.get(task.agentKey);
    return agent ? [{ agent, text: task.text }] : [];
  });
  const agents = seen.map((agent) => ({ ...agent, inRoom: room?.inRoom.has(agent.id) ?? false }));
  return ok({ agents, roomId: room?.roomId ?? null, firstTasks });
}

/**
 * #1410 (ADR-0175): the active agent of the workspace written for this template agent, or a new one; `null` when it
 * exists and the person does not see it (#945): it stays the team's, and nothing of it is told. A namesake that is not
 * the template's holds its name: the agent takes the next free one (`Guide2`, `Guide3`…). Another click writing it at
 * the same time makes `createAgent` answer `agent_name_taken`, and the next round finds that agent by its identity.
 */
async function ensureTemplateAgent(
  deps: TeamDeps,
  auth: AuthContext,
  template: TeamTemplate,
  agent: TeamTemplateAgent,
  context: { model: string | null; companyDescription: string | null },
): Promise<
  Result<{ agent: TeamAgent | null; created: boolean }, { code: "forbidden" } | { code: "model_not_supported" }>
> {
  const templateAgent = `${template.id}.${agent.key}`;
  for (let race = 0; race < NAME_RACES; race += 1) {
    const existing = await findActiveTemplateAgent(deps.db, auth, templateAgent);
    if (existing) {
      const view = await getAgent(deps, auth, existing.id);
      return ok({ agent: view.ok ? { id: view.value.id, name: view.value.name } : null, created: false });
    }
    if (context.model === null) return err({ code: "model_not_supported" });
    const name = freeName(agent.name, await findActiveAgentNamesStartingWith(deps.db, auth, agent.name));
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
  throw new Error(`The template agent ${templateAgent} lost the race for a name ${NAME_RACES} times`);
}

/** The template's name when free, else the first `<name><n>` from 2 that no active agent has, without regard to case. */
function freeName(name: string, taken: Set<string>): string {
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; ; n += 1) {
    const candidate = `${name}${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/**
 * #1410 (ADR-0175): the team's Room, written on the first click, and each agent in it; the first agent that enters it
 * becomes its lead (`addRoomAgent`). `null` when the person cannot open the team's Room or put agents in it: it was
 * written by someone else. `inRoom` holds the agents that are in it now.
 */
async function joinTeamRoom(
  deps: TeamDeps,
  auth: AuthContext,
  template: TeamTemplate,
  agents: TeamAgent[],
): Promise<{ roomId: string; created: boolean; inRoom: Set<string>; enteredAt: number | null } | null> {
  if (template.roomName === null) throw new Error(`The template ${template.id} has agents but no Room name`);
  const opened = await openTeamRoom(deps, auth, { teamTemplate: template.id, name: template.roomName });
  if (!opened.ok) return null;
  const { roomId, created } = opened.value;
  const inRoom = new Set<string>();
  // #1411: the seq of the first agent's entry in this click, the welcome's trigger.
  let enteredAt: number | null = null;
  for (const agent of agents) {
    const added = await addRoomAgent(deps, auth, { roomId, eventId: uuidv7(deps.clock.now()), agentId: agent.id });
    if (added.ok) {
      inRoom.add(agent.id);
      enteredAt ??= added.value.event.seq;
      continue;
    }
    switch (added.error.code) {
      case "agent_already_in_room":
        inRoom.add(agent.id);
        break;
      // The team's Room is someone else's: the agents stay in the catalog.
      case "room_not_found":
      case "not_room_admin":
      case "room_archived":
        return null;
      // ADR-0082: an agent whose Collections a member does not read stays out, and `inRoom` says so.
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
  return { roomId, created, inRoom, enteredAt };
}

function assertNever(value: never): never {
  throw new Error(`Unexpected refusal: ${JSON.stringify(value)}`);
}
