import {
  type DataSourceListResponse,
  DataSourceParam,
  fromPublicId,
  NodeListQuery,
  type NodeListResponse,
  toPublicId,
} from "@agora/contracts";
import { type Deps, listLibraryDataSources, listLibraryNodes } from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

function libraryProblem(c: Context, error: { code: "forbidden" } | { code: "data_source_not_found" }) {
  switch (error.code) {
    case "forbidden":
      return problem(c, {
        status: 403,
        code: "forbidden",
        title: "Only Owners manage the Library",
        detail: "Ask an Owner of the workspace.",
      });
    case "data_source_not_found":
      return problem(c, { status: 404, code: "not_found", title: "Not found" });
    default:
      return assertNever(error);
  }
}

/** The tree an Owner browses to choose the items of a Collection (#245), from the Core's index. */
export const libraryRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("/data-sources", async (c) => {
      const result = await listLibraryDataSources(deps, c.get("auth"));
      if (!result.ok) return libraryProblem(c, result.error);
      const body: DataSourceListResponse = {
        dataSources: result.value.map((source) => ({
          id: toPublicId("dataSource", source.id),
          name: source.name,
          kind: source.kind,
        })),
      };
      return c.json(body, 200);
    })
    .get(
      "/data-sources/:dataSourceId/nodes",
      validate("param", DataSourceParam),
      validate("query", NodeListQuery),
      async (c) => {
        const result = await listLibraryNodes(deps, c.get("auth"), {
          // The schema already checked the prefix; the conversion cannot fail here.
          dataSourceId: fromPublicId("dataSource", c.req.valid("param").dataSourceId) ?? "",
          ...c.req.valid("query"),
        });
        if (!result.ok) return libraryProblem(c, result.error);
        const body: NodeListResponse = { nodes: result.value.nodes, nextCursor: result.value.nextCursor };
        return c.json(body, 200);
      },
    );
