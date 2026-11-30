import {
  type AcceptedProposal,
  AcceptProposalBody,
  ConversationListQuery,
  type ConversationListResponse,
  ConversationParam,
  type ConversationResponse,
  type ConversationSummary,
  CreateConversationBody,
  ProposalParam,
  RenameConversationBody,
  type TalkableAgentsResponse,
  toPublicId,
} from "@agora/contracts";
import {
  acceptCreationProposal,
  type ConversationView,
  type Deps,
  declineCreationProposal,
  deleteConversation,
  listOwnConversations,
  listTalkableAgents,
  mayTalkToAgent,
  openConversation,
  renameConversation,
  startConversation,
} from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { NOT_FOUND } from "./rooms.problems.ts";
import { fieldsOf, skillProblem, toSkillDto } from "./skills.routes.ts";

/** The schema checked the `room_` prefix of the id: what follows it is the bare id (ADR-0013). */
const bareId = (conversationId: string) => conversationId.slice("room_".length);

/** The bare ids of a proposal's routes; the schema already checked their prefixes. */
const proposalOf = (param: { conversationId: string; proposalId: string }) => ({
  conversationId: bareId(param.conversationId),
  proposalId: param.proposalId.slice("proposal_".length),
});

const PROPOSAL_DECIDED = {
  status: 409,
  code: "proposal_decided",
  title: "The proposal was already decided",
  detail: "This proposal was already decided.",
} as const;

const toSummaryDto = (conversation: ConversationView): ConversationSummary => ({
  id: toPublicId("room", conversation.id),
  title: conversation.title,
  createdAt: conversation.createdAt.toISOString(),
  agentId: conversation.agentId === null ? null : toPublicId("agent", conversation.agentId),
});

/**
 * ADR-0086: the conversations of the personal chat, each only for its owner. Another person, an Owner of the workspace
 * included, gets 404 as for one that does not exist. Their messages and live stream are the Room's routes'.
 */
export const conversationRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    // "" and "/" are the same path for Hono: `/conversations` itself.
    .post("", validate("json", CreateConversationBody), async (c) => {
      const { title, agentId } = c.req.valid("json");
      const result = await startConversation({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        title,
        agentId: agentId?.slice("agent_".length),
      });
      if (!result.ok) {
        // ADR-0169: an agent the person does not talk to reads as one that does not exist.
        if (result.error.code === "agent_not_found") return problem(c, NOT_FOUND);
        // Removed from the workspace while the request ran: the same answer as their next request gets.
        return problem(c, { status: 401, code: "unauthorized", title: "Sign in to continue" });
      }
      return c.json(toSummaryDto(result.value), 201);
    })
    // ADR-0169: the agents the person may open a conversation with. A literal path, before `/:conversationId`.
    .get("/agents", async (c) => {
      const agents = await listTalkableAgents(deps, c.get("auth"));
      const body: TalkableAgentsResponse = {
        agents: agents.map((agent) => ({ id: toPublicId("agent", agent.id), name: agent.name })),
      };
      return c.json(body, 200);
    })
    .get("", validate("query", ConversationListQuery), async (c) => {
      const { before, limit } = c.req.valid("query");
      const page = await listOwnConversations(deps, c.get("auth"), {
        before: before?.slice("room_".length),
        limit,
      });
      const body: ConversationListResponse = {
        conversations: page.conversations.map(toSummaryDto),
        ...(page.next === undefined ? {} : { next: toPublicId("room", page.next) }),
      };
      return c.json(body, 200);
    })
    .get("/:conversationId", validate("param", ConversationParam), async (c) => {
      const conversationId = bareId(c.req.valid("param").conversationId);
      const result = await openConversation({ ...deps, logger: c.get("logger") }, c.get("auth"), conversationId);
      if (!result.ok) return problem(c, NOT_FOUND);
      const body: ConversationResponse = { ...toSummaryDto(result.value), lastSeq: result.value.lastSeq };
      return c.json(body, 200);
    })
    .patch(
      "/:conversationId",
      validate("param", ConversationParam),
      validate("json", RenameConversationBody),
      async (c) => {
        const result = await renameConversation(
          { ...deps, conversationTalk: mayTalkToAgent, logger: c.get("logger") },
          c.get("auth"),
          {
            conversationId: bareId(c.req.valid("param").conversationId),
            title: c.req.valid("json").title,
          },
        );
        if (!result.ok) return problem(c, NOT_FOUND);
        return c.json(toSummaryDto(result.value), 200);
      },
    )
    // #848: the person validates what Metis proposed, as it is or as they saved it in the editor; this alone creates.
    .post(
      "/:conversationId/proposals/:proposalId/accept",
      validate("param", ProposalParam),
      validate("json", AcceptProposalBody),
      async (c) => {
        const { skill } = c.req.valid("json");
        const result = await acceptCreationProposal({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          ...proposalOf(c.req.valid("param")),
          edited: skill && fieldsOf(skill),
        });
        if (!result.ok) {
          switch (result.error.code) {
            case "proposal_not_found":
              return problem(c, NOT_FOUND);
            case "proposal_decided":
              return problem(c, PROPOSAL_DECIDED);
            // Only the conversation's owner gets this far, so the detail reveals nothing to anyone else.
            case "forbidden":
              return problem(c, {
                status: 404,
                code: "not_found",
                title: "Not found",
                detail: "Your role in this workspace doesn't let you create this.",
              });
            default:
              return skillProblem(c, result.error);
          }
        }
        const body: AcceptedProposal = { kind: "skill", skill: toSkillDto(result.value.skill) };
        return c.json(body, 200);
      },
    )
    .post("/:conversationId/proposals/:proposalId/decline", validate("param", ProposalParam), async (c) => {
      const result = await declineCreationProposal(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        proposalOf(c.req.valid("param")),
      );
      if (!result.ok) return problem(c, result.error.code === "proposal_decided" ? PROPOSAL_DECIDED : NOT_FOUND);
      return c.body(null, 204);
    })
    // ADR-0086 (D3): the conversation leaves every read at once; a separate purge removes its events later.
    .delete("/:conversationId", validate("param", ConversationParam), async (c) => {
      const result = await deleteConversation({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        conversationId: bareId(c.req.valid("param").conversationId),
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      return c.body(null, 204);
    });
