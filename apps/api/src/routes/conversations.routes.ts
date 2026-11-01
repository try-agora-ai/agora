import {
  ConversationListQuery,
  type ConversationListResponse,
  ConversationParam,
  type ConversationResponse,
  type ConversationSummary,
  CreateConversationBody,
  fromPublicId,
  RenameConversationBody,
  toPublicId,
} from "@agora/contracts";
import {
  type ConversationView,
  createConversation,
  type Deps,
  deleteConversation,
  getConversation,
  listConversations,
  renameConversation,
} from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { assertNever, NOT_FOUND } from "./rooms.problems.ts";

const toSummaryDto = (conversation: ConversationView): ConversationSummary => ({
  id: toPublicId("room", conversation.id),
  title: conversation.title,
  createdAt: conversation.createdAt.toISOString(),
});

/**
 * ADR-0086: the conversations of the personal chat, each only for its owner. Another person, an Owner of the workspace
 * included, gets 404 as for one that does not exist. Their messages and live stream are the Room's routes'.
 */
export const conversationRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .post("/", validate("json", CreateConversationBody), async (c) => {
      const result = await createConversation({ ...deps, logger: c.get("logger") }, c.get("auth"), c.req.valid("json"));
      if (!result.ok) {
        switch (result.error.code) {
          // The schema already refused these; the domain checks them again for any other caller.
          case "conversation_title_required":
          case "conversation_title_too_long":
            return problem(c, { status: 400, code: "validation_failed", title: "Invalid request" });
          // Removed from the workspace while the request ran: the same answer as their next request gets.
          case "not_in_workspace":
            return problem(c, { status: 401, code: "unauthorized", title: "Sign in to continue" });
          default:
            return assertNever(result.error);
        }
      }
      return c.json(toSummaryDto(result.value), 201);
    })
    .get("/", validate("query", ConversationListQuery), async (c) => {
      const { before, limit } = c.req.valid("query");
      const page = await listConversations(deps, c.get("auth"), {
        before: before === undefined ? undefined : fromPublicId("room", before),
        limit,
      });
      const body: ConversationListResponse = {
        conversations: page.conversations.map(toSummaryDto),
        ...(page.next === undefined ? {} : { next: toPublicId("room", page.next) }),
      };
      return c.json(body, 200);
    })
    .get("/:conversationId", validate("param", ConversationParam), async (c) => {
      // The schema already checked the prefix; the conversion cannot fail here.
      const conversationId = fromPublicId("room", c.req.valid("param").conversationId) ?? "";
      const result = await getConversation({ ...deps, logger: c.get("logger") }, c.get("auth"), conversationId);
      if (!result.ok) return problem(c, NOT_FOUND);
      const body: ConversationResponse = { ...toSummaryDto(result.value), lastSeq: result.value.lastSeq };
      return c.json(body, 200);
    })
    .patch(
      "/:conversationId",
      validate("param", ConversationParam),
      validate("json", RenameConversationBody),
      async (c) => {
        const result = await renameConversation({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          conversationId: fromPublicId("room", c.req.valid("param").conversationId) ?? "",
          title: c.req.valid("json").title,
        });
        if (!result.ok) {
          switch (result.error.code) {
            case "conversation_not_found":
              return problem(c, NOT_FOUND);
            case "conversation_title_required":
            case "conversation_title_too_long":
              return problem(c, { status: 400, code: "validation_failed", title: "Invalid request" });
            default:
              return assertNever(result.error);
          }
        }
        return c.json(toSummaryDto(result.value), 200);
      },
    )
    // ADR-0086 (D3): the conversation leaves every read at once; a separate purge removes its events later.
    .delete("/:conversationId", validate("param", ConversationParam), async (c) => {
      const result = await deleteConversation({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        conversationId: fromPublicId("room", c.req.valid("param").conversationId) ?? "",
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      return c.body(null, 204);
    });
