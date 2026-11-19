import {
  type DirectMessageListResponse,
  DirectMessageParam,
  type DirectMessagePeopleResponse,
  type DirectMessageSummary,
  fromPublicId,
  OpenDirectMessageBody,
  toPublicId,
} from "@agora/contracts";
import {
  type Deps,
  type DirectMessageView,
  getDirectMessage,
  listDirectMessages,
  listPeopleToMessage,
  openDirectMessage,
} from "@agora/domain";
import { recordDirectMessageOpened } from "@agora/telemetry";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { assertNever, NOT_FOUND } from "./rooms.problems.ts";

const toSummaryDto = (directMessage: DirectMessageView): DirectMessageSummary => ({
  id: toPublicId("room", directMessage.id),
  with: { id: toPublicId("user", directMessage.with.id), name: directMessage.with.name },
  lastActivityAt: directMessage.lastActivityAt.toISOString(),
  unread: directMessage.unread,
});

/**
 * ADR-0135: the person's direct messages, each only for its two people. Anyone else, an Owner or a Manager of the
 * workspace included, never sees one; its messages, reading and live stream are the Room's routes'.
 */
export const directMessageRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    // "" and "/" are the same path for Hono: `/direct-messages` itself.
    .get("", async (c) => {
      const body: DirectMessageListResponse = {
        directMessages: (await listDirectMessages(deps, c.get("auth"))).map(toSummaryDto),
      };
      return c.json(body, 200);
    })
    .get("/people", async (c) => {
      const people = await listPeopleToMessage(deps, c.get("auth"));
      const body: DirectMessagePeopleResponse = {
        people: people.map((person) => ({ id: toPublicId("user", person.id), name: person.name })),
      };
      return c.json(body, 200);
    })
    // After "/people": a literal path comes before the parameter.
    .get("/:roomId", validate("param", DirectMessageParam), async (c) => {
      const result = await getDirectMessage(
        deps,
        c.get("auth"),
        fromPublicId("room", c.req.valid("param").roomId) ?? "",
      );
      if (!result.ok) return problem(c, NOT_FOUND);
      return c.json(toSummaryDto(result.value), 200);
    })
    .post("", validate("json", OpenDirectMessageBody), async (c) => {
      const result = await openDirectMessage({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        userId: fromPublicId("user", c.req.valid("json").userId) ?? "",
      });
      if (!result.ok) {
        switch (result.error.code) {
          case "cannot_message_yourself":
            return problem(c, {
              status: 400,
              code: "cannot_message_yourself",
              title: "You can't message yourself",
              detail: "Use your personal chat to write for yourself.",
            });
          // A person of another workspace, removed or unknown: the same answer, so none of them is revealed.
          case "person_not_found":
            return problem(c, NOT_FOUND);
          // Removed from the workspace while the request ran: the same answer as their next request gets.
          case "not_in_workspace":
            return problem(c, { status: 401, code: "unauthorized", title: "Sign in to continue" });
          default:
            return assertNever(result.error);
        }
      }
      recordDirectMessageOpened(result.value.created ? "created" : "found");
      return c.json(toSummaryDto(result.value.directMessage), result.value.created ? 201 : 200);
    });
