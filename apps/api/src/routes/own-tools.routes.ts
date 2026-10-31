import {
  fromPublicId,
  type OwnToolAccountListResponse,
  type StartConnectionResponse,
  ToolParam,
  toPublicId,
} from "@agora/contracts";
import { type Deps, disconnectOwnToolAccount, listOwnToolAccountViews, startOwnToolAccount } from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

type OwnToolError = { code: "forbidden" } | { code: "tool_not_found" } | { code: "provider_unavailable" };

function ownToolProblem(c: Context, error: OwnToolError) {
  switch (error.code) {
    // A Tool the person may not connect, and an account that is not theirs, are answered as ones that do not exist.
    case "forbidden":
    case "tool_not_found":
      return problem(c, { status: 404, code: "not_found", title: "Not found" });
    case "provider_unavailable":
      return problem(c, {
        status: 503,
        code: "provider_unavailable",
        title: "The connection could not be started",
        detail: "Try again in a few minutes.",
      });
    default:
      return assertNever(error);
  }
}

/** The bare id of the Tool of the route; the schema already checked its prefix. */
const toolIdOf = (param: { toolId: string }) => fromPublicId("tool", param.toolId) ?? "";

/**
 * #624 (ADR-0078): the person's own accounts on the personal Tools, for any person of the workspace, apart from
 * `/library/tools`, which stays the Owner's: the list, connecting by the server's OAuth (the return is the Tools'
 * callback) and disconnecting. Only the caller's own account: none of these takes another person.
 */
export const ownToolRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("/", async (c) => {
      const result = await listOwnToolAccountViews(deps, c.get("auth"));
      if (!result.ok) return ownToolProblem(c, result.error);
      const body: OwnToolAccountListResponse = {
        tools: result.value.map((tool) => ({
          toolId: toPublicId("tool", tool.toolId),
          name: tool.name,
          serverUrl: tool.serverUrl,
          audience:
            tool.audience === null
              ? null
              : { collectionId: toPublicId("collection", tool.audience.collectionId), name: tool.audience.name },
          connectedAt: tool.connectedAt?.toISOString() ?? null,
          needsReconnecting: tool.needsReconnecting,
        })),
      };
      return c.json(body, 200);
    })
    .post("/:toolId/connect", validate("param", ToolParam), async (c) => {
      const result = await startOwnToolAccount(deps, c.get("auth"), { toolId: toolIdOf(c.req.valid("param")) });
      if (!result.ok) return ownToolProblem(c, result.error);
      const body: StartConnectionResponse = { authorizationUrl: result.value.authorizationUrl };
      return c.json(body, 200);
    })
    .delete("/:toolId/account", validate("param", ToolParam), async (c) => {
      const result = await disconnectOwnToolAccount(deps, c.get("auth"), { toolId: toolIdOf(c.req.valid("param")) });
      if (!result.ok) return ownToolProblem(c, result.error);
      return c.body(null, 204);
    });
