import { ConnectorsContract, fromPublicId } from "@agora/contracts";
import { allowsKnowledgeIndexing, type Deps } from "@agora/domain";
import type { z } from "zod";
import { hasBearerToken } from "../http/bearer-token.ts";
import { factory } from "../http/factory.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const notFound = { status: 404, code: "not_found", title: "Not found" } as const;

/**
 * ADR-0159 (#1350): the Connectors ask, before a document goes to the Core, whether the workspace's plan lets it index
 * more. An internal route with no session: only the token the API itself sends the Connectors (`CONNECTORS_API_TOKEN`),
 * which they send back, checked before anything else. Without the Connectors configured it answers 404, as if it did
 * not exist. A read, so a `GET`: it changes nothing, and no cookie reaches it.
 */
export const connectorsIndexingRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use("*", async (c, next) => {
      const expected = deps.connectorsToken;
      if (expected === undefined) return problem(c, notFound);
      if (!hasBearerToken(c.req.header("authorization"), expected)) {
        c.get("logger").warn("connectors call refused", { reason: "token" });
        return problem(c, { status: 401, code: "unauthorized", title: "Invalid token" });
      }
      await next();
    })
    .get("/workspaces/:workspace_id/indexing", validate("param", ConnectorsContract.IndexingParam), async (c) => {
      // The schema checked the prefix and the form.
      const workspaceId = fromPublicId("workspace", c.req.valid("param").workspace_id) ?? "";
      const allowed = await allowsKnowledgeIndexing(deps, { workspaceId });
      return c.json({ allowed } satisfies z.infer<typeof ConnectorsContract.IndexingResponse>);
    });
