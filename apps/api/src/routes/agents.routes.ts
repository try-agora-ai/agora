import {
  AgentAccessRequestBody,
  type AgentAccessRequestResponse,
  AgentAssistBody,
  type AgentAssistResponse,
  AgentBody,
  AgentKnowledgeImpactBody,
  type AgentKnowledgeImpactResponse,
  type AgentListResponse,
  AgentParam,
  type AgentReplyRatingsResponse,
  type AgentResponse,
  type AgentRoomsResponse,
  type AgentSkillChoiceListResponse,
  type AgentToolChoiceListResponse,
  fromPublicId,
  type ModelListResponse,
  RestoreAgentBody,
  TalkAudienceBody,
  type TalkAudienceResponse,
  toPublicId,
} from "@agora/contracts";
import {
  type AgentView,
  archiveAgent,
  assistAgent,
  createAgent,
  type Deps,
  editAgent,
  getAgent,
  getTalkAudience,
  inviteAddressOf,
  listAgentRooms,
  listAgentSkillChoices,
  listAgents,
  listAgentToolChoices,
  listAllowedModels,
  previewAgentKnowledgeImpact,
  readAgentReplyRatings,
  requestAgentAccess,
  restoreAgent,
  type SetTalkAudienceError,
  setTalkAudience,
  type TalkAudienceView,
  withAgentLibrary,
} from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { type ProblemInput, problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { toMissingKnowledgeAccessDto } from "./agent-knowledge.dto.ts";
import { metisBodyLimit, metisProblem } from "./metis.problems.ts";
import { ACCESS_REQUESTS_LIMITED } from "./rooms.problems.ts";

const toAgentDto = (agent: AgentView, inviteDomain?: string): AgentResponse => ({
  inviteEmail: inviteDomain === undefined ? null : inviteAddressOf(agent, inviteDomain),
  id: toPublicId("agent", agent.id),
  name: agent.name,
  description: agent.description,
  instructions: agent.instructions,
  model: { id: agent.model.id, name: agent.model.name },
  reasoningLevel: agent.reasoningLevel,
  version: agent.version,
  archived: agent.archived,
  createdBy: { id: toPublicId("user", agent.createdBy.id), name: agent.createdBy.name },
  editedBy: agent.editedBy && { id: toPublicId("user", agent.editedBy.id), name: agent.editedBy.name },
  editReason: agent.editReason,
  canManage: agent.canManage,
  tools: agent.tools.map((tool) => ({ id: toPublicId("tool", tool.id), name: tool.name })),
  skills: agent.skills.map((skill) => ({
    id: toPublicId("skill", skill.id),
    name: skill.name,
    archived: skill.archived,
  })),
  collections: agent.collections.map((collection) => ({
    id: toPublicId("collection", collection.id),
    name: collection.name,
  })),
  hiddenCollectionCount: agent.hiddenCollectionCount,
});

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

type AgentError =
  | { code: "agent_not_found" }
  | { code: "forbidden" }
  | { code: "agent_archived" }
  | { code: "model_not_supported" }
  | { code: "agent_name_taken" }
  | { code: "tool_not_found" }
  | { code: "skill_not_found" }
  | { code: "collection_not_found" }
  | { code: "knowledge_forbidden" };

// The `detail` of the field errors starts with the field, as the 400 of the contract does: the form shows it there.
/** #756: the answers to a person's request for an agent's Collections that are refused, by the domain's code. */
const AGENT_ACCESS_PROBLEMS = {
  agent_not_found: { status: 404, code: "not_found", title: "Not found" },
  nothing_to_request: {
    status: 409,
    code: "nothing_to_request",
    title: "Nothing to request",
    detail: "You can already read everything this agent knows.",
  },
  event_id_conflict: {
    status: 409,
    code: "event_id_conflict",
    title: "Event id already used",
    detail: "This eventId was already used for another request. Send it with a new eventId.",
  },
  rate_limited: ACCESS_REQUESTS_LIMITED,
} as const satisfies Record<string, ProblemInput<404 | 409 | 429>>;

function agentProblem(c: Context, error: AgentError) {
  switch (error.code) {
    case "agent_not_found":
      return problem(c, { status: 404, code: "not_found", title: "Not found" });
    // The person is in the workspace and sees the catalog: 403, not 404 (#16).
    case "forbidden":
      return problem(c, {
        status: 403,
        code: "forbidden",
        title: "Only Owners, and people they allow, manage agents",
        detail: "Ask an Owner of the workspace.",
      });
    case "agent_archived":
      return problem(c, {
        status: 409,
        code: "agent_archived",
        title: "The agent is archived",
        detail: "Restore it before editing.",
      });
    case "model_not_supported":
      return problem(c, {
        status: 400,
        code: "model_not_supported",
        title: "The model is not available",
        detail: "model: Choose one of the models offered.",
      });
    case "agent_name_taken":
      return problem(c, {
        status: 409,
        code: "agent_name_taken",
        title: "The name is taken",
        detail: "name: Another agent in this workspace has this name.",
      });
    // #384: a Tool of another workspace is answered as one retired, without telling which.
    case "tool_not_found":
      return problem(c, {
        status: 422,
        code: "validation_failed",
        title: "A Tool is not available",
        detail: "toolIds: Choose Tools of this workspace that are not retired.",
      });
    // #644: a Skill of another workspace is answered as one archived, without telling which.
    case "skill_not_found":
      return problem(c, {
        status: 422,
        code: "validation_failed",
        title: "A Skill is not available",
        detail: "skillIds: Choose Skills of this workspace that are not archived.",
      });
    // #753 (ADR-0082): a Collection of another workspace is answered as one removed, without telling which.
    case "collection_not_found":
      return problem(c, {
        status: 422,
        code: "validation_failed",
        title: "A Collection is not available",
        detail: "collectionIds: Choose Collections of this workspace that were not removed.",
      });
    // ADR-0082: without telling which Collection, whose name the person may not see.
    case "knowledge_forbidden":
      return problem(c, {
        status: 403,
        code: "forbidden",
        title: "You don't have access to all of this agent's Collections",
        detail: "Ask an Owner for access to the Collections this agent knows.",
      });
    default:
      return assertNever(error);
  }
}

/** ADR-0169: the audience as the API answers it, its ids public. */
const toTalkAudienceDto = (view: TalkAudienceView): TalkAudienceResponse => ({
  kind: view.kind,
  people: view.people.map((person) => ({ id: toPublicId("user", person.id), name: person.name })),
  groups: view.groups.map((group) => ({ id: toPublicId("group", group.id), name: group.name })),
  canChange: view.canChange,
  choices: view.choices && {
    people: view.choices.people.map((person) => ({ id: toPublicId("user", person.id), name: person.name })),
    groups: view.choices.groups.map((group) => ({ id: toPublicId("group", group.id), name: group.name })),
  },
});

function talkAudienceProblem(c: Context, error: SetTalkAudienceError) {
  switch (error.code) {
    case "agent_not_found":
    case "forbidden":
      return agentProblem(c, error);
    // A person or a group of another workspace reads as one that is gone, without telling which.
    case "person_not_found":
      return problem(c, {
        status: 422,
        code: "validation_failed",
        title: "A person is not available",
        detail: "userIds: Choose people of this workspace.",
      });
    case "group_not_found":
      return problem(c, {
        status: 422,
        code: "validation_failed",
        title: "A group is not available",
        detail: "groupIds: Choose groups of this workspace that were not removed.",
      });
    default:
      return assertNever(error);
  }
}

/** #761: the draft as the domain takes it, its ids bare (ADR-0013), checked by the schema already. */
const assistDraftOf = (draft: AgentAssistBody["draft"]) => ({
  ...draft,
  toolIds: draft.toolIds.map((id) => id.slice("tool_".length)),
  skillIds: draft.skillIds.map((id) => id.slice("skill_".length)),
  collectionIds: draft.collectionIds.map((id) => id.slice("collection_".length)),
});

/** #761: a suggestion as the API answers it, its ids public. */
function toSuggestionDto(suggestion: AgentAssistResponse["suggestions"][number]) {
  switch (suggestion.field) {
    case "toolIds":
      return { field: suggestion.field, value: suggestion.value.map((id) => toPublicId("tool", id)) };
    case "skillIds":
      return { field: suggestion.field, value: suggestion.value.map((id) => toPublicId("skill", id)) };
    case "collectionIds":
      return { field: suggestion.field, value: suggestion.value.map((id) => toPublicId("collection", id)) };
    default:
      return suggestion;
  }
}

// The schema already checked the prefix; the conversion cannot fail here.
const agentIdOf = (param: { agentId: string }) => fromPublicId("agent", param.agentId) ?? "";

/** The body as the domain takes it: the Tools and Skills by their bare ids (ADR-0013), checked by the schema already. */
const fieldsOf = (body: AgentBody) => ({
  ...body,
  toolIds: body.toolIds?.map((toolId) => fromPublicId("tool", toolId) ?? ""),
  skillIds: body.skillIds?.map((skillId) => fromPublicId("skill", skillId) ?? ""),
  collectionIds: body.collectionIds?.map((collectionId) => fromPublicId("collection", collectionId) ?? collectionId),
});

// #384: the agents' use cases take the Tools of their versions from the Library, which sits above them; #644: and the
// Skills; #753: and the Collections.
export const agentRoutes = (base: Deps) => {
  const deps = withAgentLibrary(base);
  return (
    factory
      .createApp()
      .use(requireSession(deps), requireWorkspace)
      .get("/", async (c) => {
        const { agents, canCreate } = await listAgents(deps, c.get("auth"));
        const body: AgentListResponse = {
          agents: agents.map((agent) => toAgentDto(agent, deps.calls?.calendarInvites?.domain)),
          canCreate,
        };
        return c.json(body, 200);
      })
      // A literal path before `/:agentId`, or it would be read as an agent id.
      .get("/models", async (c) => {
        // #950: only the models the workspace leaves on, and the default of a new agent.
        const body: ModelListResponse = await listAllowedModels(deps, c.get("auth"));
        return c.json(body, 200);
      })
      // #390: the Tools to pick for an agent; anyone who cannot create agents is answered as for nothing there.
      .get("/tools", async (c) => {
        const result = await listAgentToolChoices(deps, c.get("auth"));
        if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
        const body: AgentToolChoiceListResponse = {
          tools: result.value.map((tool) => ({
            id: toPublicId("tool", tool.id),
            name: tool.name,
            serverUrl: tool.serverUrl,
            audience: tool.audience,
          })),
        };
        return c.json(body, 200);
      })
      // #644: the Skills to pick for an agent, answered as the Tools are.
      .get("/skills", async (c) => {
        const result = await listAgentSkillChoices(deps, c.get("auth"));
        if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
        const body: AgentSkillChoiceListResponse = {
          skills: result.value.map((skill) => ({
            id: toPublicId("skill", skill.id),
            name: skill.name,
            description: skill.description,
          })),
        };
        return c.json(body, 200);
      })
      .post("/", validate("json", AgentBody), async (c) => {
        const result = await createAgent(
          { ...deps, logger: c.get("logger") },
          c.get("auth"),
          fieldsOf(c.req.valid("json")),
          // #1409 (ADR-0170): created without Collections, the agent reads the Company.
          { readsCompanyByDefault: true },
        );
        if (!result.ok) return agentProblem(c, result.error);
        return c.json(toAgentDto(result.value, deps.calls?.calendarInvites?.domain), 201);
      })
      // #761, ADR-0083: Metis in the agent's editor; who may not create agents is answered as for nothing there.
      .post("/assist", metisBodyLimit, validate("json", AgentAssistBody), async (c) => {
        const body = c.req.valid("json");
        const result = await assistAgent({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          draft: assistDraftOf(body.draft),
          messages: body.messages,
        });
        if (!result.ok) return metisProblem(c, result.error);
        const answer: AgentAssistResponse = {
          text: result.value.text,
          suggestions: result.value.suggestions.map(toSuggestionDto),
        };
        return c.json(answer, 200);
      })
      .get("/:agentId", validate("param", AgentParam), async (c) => {
        const result = await getAgent(deps, c.get("auth"), agentIdOf(c.req.valid("param")));
        if (!result.ok) return agentProblem(c, result.error);
        return c.json(toAgentDto(result.value, deps.calls?.calendarInvites?.domain), 200);
      })
      // Launch pack: the counts of the agent's reply ratings, for who sees Usage; anyone else gets 404.
      .get("/:agentId/reply-ratings", validate("param", AgentParam), async (c) => {
        const result = await readAgentReplyRatings(deps, c.get("auth"), { agentId: agentIdOf(c.req.valid("param")) });
        if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
        const body: AgentReplyRatingsResponse = result.value;
        return c.json(body, 200);
      })
      // #756 (ADR-0082): a person asks the Owners, for themself, for the access to the agent's Collections they lack.
      .post(
        "/:agentId/access-requests",
        validate("param", AgentParam),
        validate("json", AgentAccessRequestBody),
        async (c) => {
          const result = await requestAgentAccess({ ...deps, logger: c.get("logger") }, c.get("auth"), {
            agentId: agentIdOf(c.req.valid("param")),
            eventId: c.req.valid("json").eventId,
          });
          if (!result.ok) {
            if (result.error.code === "rate_limited") c.header("retry-after", String(result.error.retryAfterSeconds));
            return problem(c, AGENT_ACCESS_PROBLEMS[result.error.code]);
          }
          const body: AgentAccessRequestResponse = { hiddenCollectionCount: result.value.requested };
          return c.json(body, result.value.resent ? 200 : 201);
        },
      )
      // #17: the Rooms the agent is in, for the confirmation of archiving it.
      .get("/:agentId/rooms", validate("param", AgentParam), async (c) => {
        const result = await listAgentRooms(deps, c.get("auth"), agentIdOf(c.req.valid("param")));
        if (!result.ok) return agentProblem(c, result.error);
        const body: AgentRoomsResponse = {
          rooms: result.value.rooms.map((room) => ({
            id: toPublicId("room", room.id),
            name: room.name,
            ...(room.suspended && { suspended: true as const }),
          })),
          otherRooms: result.value.otherRooms,
        };
        return c.json(body, 200);
      })
      // ADR-0169: who talks to the agent in a personal conversation, for whoever sees it; changed by who manages it.
      .get("/:agentId/talk-audience", validate("param", AgentParam), async (c) => {
        const result = await getTalkAudience(deps, c.get("auth"), agentIdOf(c.req.valid("param")));
        if (!result.ok) return agentProblem(c, result.error);
        return c.json(toTalkAudienceDto(result.value), 200);
      })
      .put("/:agentId/talk-audience", validate("param", AgentParam), validate("json", TalkAudienceBody), async (c) => {
        const body = c.req.valid("json");
        const result = await setTalkAudience({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          agentId: agentIdOf(c.req.valid("param")),
          kind: body.kind,
          userIds: body.userIds.map((id) => fromPublicId("user", id) ?? ""),
          groupIds: body.groupIds.map((id) => fromPublicId("group", id) ?? ""),
        });
        if (!result.ok) return talkAudienceProblem(c, result.error);
        return c.json(toTalkAudienceDto(result.value), 200);
      })
      .post(
        "/:agentId/knowledge-impact",
        validate("param", AgentParam),
        validate("json", AgentKnowledgeImpactBody),
        async (c) => {
          const result = await previewAgentKnowledgeImpact(deps, c.get("auth"), {
            agentId: agentIdOf(c.req.valid("param")),
            collectionIds: c.req.valid("json").collectionIds.map((id) => fromPublicId("collection", id) ?? id),
          });
          if (!result.ok && result.error.code === "collection_not_found") {
            return problem(c, AGENT_ACCESS_PROBLEMS.agent_not_found);
          }
          if (!result.ok) return agentProblem(c, result.error);
          const body: AgentKnowledgeImpactResponse = {
            rooms: result.value.rooms.map((room) => ({
              id: toPublicId("room", room.id),
              name: room.name,
              currentStatus: room.currentStatus,
              status: room.status,
              missingAccess: room.missingAccess.map(toMissingKnowledgeAccessDto),
            })),
            otherRooms: result.value.otherRooms,
          };
          return c.json(body, 200);
        },
      )
      .put("/:agentId", validate("param", AgentParam), validate("json", AgentBody), async (c) => {
        const result = await editAgent(
          { ...deps, logger: c.get("logger") },
          c.get("auth"),
          agentIdOf(c.req.valid("param")),
          fieldsOf(c.req.valid("json")),
        );
        if (!result.ok) return agentProblem(c, result.error);
        return c.json(toAgentDto(result.value, deps.calls?.calendarInvites?.domain), 200);
      })
      .post("/:agentId/archive", validate("param", AgentParam), async (c) => {
        const result = await archiveAgent(
          { ...deps, logger: c.get("logger") },
          c.get("auth"),
          agentIdOf(c.req.valid("param")),
        );
        if (!result.ok) return agentProblem(c, result.error);
        return c.json(toAgentDto(result.value, deps.calls?.calendarInvites?.domain), 200);
      })
      .post("/:agentId/restore", validate("param", AgentParam), validate("json", RestoreAgentBody), async (c) => {
        const { name } = c.req.valid("json");
        const result = await restoreAgent(
          { ...deps, logger: c.get("logger") },
          c.get("auth"),
          agentIdOf(c.req.valid("param")),
          name === undefined ? {} : { name },
        );
        if (!result.ok) return agentProblem(c, result.error);
        return c.json(toAgentDto(result.value, deps.calls?.calendarInvites?.domain), 200);
      })
  );
};
