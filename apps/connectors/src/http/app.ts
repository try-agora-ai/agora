import { createHash, timingSafeEqual } from "node:crypto";
import { CoreContract, fromPublicId } from "@agora/contracts";
import { errorFields } from "@agora/domain/logger";
import { traceRequest } from "@agora/telemetry";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { routePath } from "hono/route";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import type { Deps } from "../deps.ts";
import { enqueueUpsert, getDocumentUpsert } from "../upserts/upserts.ts";

// The Connectors' internal HTTP (#244): only the API calls it, with its token. The bodies are in the Core's form
// (snake_case): the API hands a document the Connectors forward to the Core as it is.

/** The closed list of the codes the Connectors answer an error with (ADR-0011). */
type ProblemCode = "unauthorized" | "invalid_request" | "not_found" | "internal";

function problem(c: Context, status: ContentfulStatusCode, code: ProblemCode, title: string) {
  return c.json({ type: "about:blank", title, status, code }, status, { "content-type": "application/problem+json" });
}

const LatestUpsertQuery = z.object({
  workspace_id: CoreContract.WorkspaceId,
  data_source_id: CoreContract.DataSourceId,
  document_id: z.string().min(1).max(512),
});

/** Compares the digests, so the time to answer says nothing of how much of the token matched. */
function sameToken(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

export function createApp(deps: Deps, options: { apiToken: string }) {
  // The authentication sits at the edge of the sub-app, so a new route cannot forget it (skill `arquitetura`).
  const internal = new Hono()
    .use(async (c, next) => {
      const header = c.req.header("authorization") ?? "";
      const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
      if (given === "" || !sameToken(given, options.apiToken)) return problem(c, 401, "unauthorized", "Unauthorized");
      await next();
    })
    // The Core's own ceiling for a body (ADR-0042): the text arrives whole and the Core cuts it.
    .post("/upserts", bodyLimit({ maxSize: 64 * 1024 * 1024 }), async (c) => {
      const body = CoreContract.UpsertDocumentRequest.safeParse(await c.req.json().catch(() => undefined));
      // ADR-0014: the body is not echoed nor logged; it may be a customer's document.
      if (!body.success) return problem(c, 400, "invalid_request", "Invalid document");
      await enqueueUpsert(deps, body.data);
      return c.json({ status: "queued" }, 202);
    })
    .get("/upserts/latest", async (c) => {
      const query = LatestUpsertQuery.safeParse(c.req.query());
      const workspaceId = query.success ? fromPublicId("workspace", query.data.workspace_id) : undefined;
      if (!query.success || workspaceId === undefined) return problem(c, 400, "invalid_request", "Invalid query");
      const upsert = await getDocumentUpsert(deps, {
        workspaceId,
        dataSourceId: query.data.data_source_id,
        documentId: query.data.document_id,
      });
      if (!upsert) return problem(c, 404, "not_found", "Not found");
      return c.json({
        status: upsert.status,
        text_bytes: upsert.textBytes,
        attempts: upsert.attempts,
        failure_code: upsert.failureCode,
      });
    });

  return (
    new Hono()
      // ADR-0033: each request in its server span, named by the route's pattern; one log line without query nor body.
      .use(async (c, next) => {
        const startedAt = performance.now();
        const route = () => {
          const path = routePath(c, -1);
          return path === "/*" ? undefined : path;
        };
        await traceRequest(
          c.req.method,
          async () => {
            await next();
            deps.logger.info("request completed", {
              method: c.req.method,
              path: route() ?? "unmatched",
              status: c.res.status,
              durationMs: Math.round(performance.now() - startedAt),
            });
          },
          () => ({ route: route(), status: c.res.status }),
        );
      })
      .get("/health", (c) => c.json({ status: "ok" }))
      .route("/v1", internal)
      .notFound((c) => problem(c, 404, "not_found", "Not found"))
      .onError((error, c) => {
        deps.logger.error("connectors request failed", errorFields(error));
        return problem(c, 500, "internal", "Internal error");
      })
  );
}
