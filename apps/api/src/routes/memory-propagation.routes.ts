import {
  CollectionDigestQuery,
  DerivedMemoryCollectionParam,
  DerivedMemoryParam,
  DerivedMemoryQuery,
  fromPublicId,
  MemoryPropagationBody,
} from "@agora/contracts";
import {
  configureMemoryPropagation,
  type Deps,
  readCollectionDigests,
  readCollectionMemory,
  readCompanyMemory,
} from "@agora/domain";
import { z } from "zod";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { type ProblemInput, problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { toCollectionDigestDto } from "./collection-digest.dto.ts";
import { toDerivedMemoryDto } from "./memory-propagation.dto.ts";

const bare = (kind: Parameters<typeof fromPublicId>[0], id: string) => z.string().parse(fromPublicId(kind, id));
const assertNever = (value: never): never => {
  throw new Error(`Unhandled propagation error: ${JSON.stringify(value)}`);
};
function propagationProblem(error: {
  code:
    | "room_not_found"
    | "collection_not_found"
    | "memory_not_found"
    | "forbidden"
    | "propagation_would_widen_access"
    | "propagation_route_conflict";
}): ProblemInput<403 | 404 | 409> {
  switch (error.code) {
    case "room_not_found":
    case "collection_not_found":
    case "memory_not_found":
      return { status: 404, code: "not_found", title: "Not found" };
    case "forbidden":
      return { status: 403, code: "forbidden", title: "Only destination administrators can configure propagation" };
    case "propagation_would_widen_access":
      return { status: 409, code: error.code, title: "Every destination reader must have access to every source" };
    case "propagation_route_conflict":
      return { status: 409, code: error.code, title: "The propagation route conflicts with its source path" };
    default:
      return assertNever(error.code);
  }
}

export const memoryPropagationRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .post("/routes", validate("json", MemoryPropagationBody), async (c) => {
      const body = c.req.valid("json");
      const result = await configureMemoryPropagation({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: bare("room", body.roomId),
        collectionId: bare("collection", body.collectionId),
        ...(body.viaCollectionId && { viaCollectionId: bare("collection", body.viaCollectionId) }),
      });
      if (!result.ok) return problem(c, propagationProblem(result.error));
      return c.json(result.value);
    })
    .get("/company", validate("query", DerivedMemoryQuery), async (c) => {
      const result = await readCompanyMemory({ ...deps, logger: c.get("logger") }, c.get("auth"), c.req.valid("query"));
      return c.json({ items: result.value.map(toDerivedMemoryDto) });
    })
    .get(
      "/collections/:collectionId",
      validate("param", DerivedMemoryCollectionParam),
      validate("query", DerivedMemoryQuery),
      async (c) => {
        const result = await readCollectionMemory({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          collectionId: bare("collection", c.req.valid("param").collectionId),
          ...c.req.valid("query"),
        });
        if (!result.ok) return problem(c, propagationProblem(result.error));
        return c.json({ items: result.value.map(toDerivedMemoryDto) });
      },
    )
    .get(
      "/collections/:collectionId/digests",
      validate("param", DerivedMemoryCollectionParam),
      validate("query", CollectionDigestQuery),
      async (c) => {
        const query = c.req.valid("query");
        const result = await readCollectionDigests({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          collectionId: bare("collection", c.req.valid("param").collectionId),
          ...(query.weekStart && { weekStart: query.weekStart }),
          ...(query.query && { query: query.query }),
        });
        if (!result.ok) return problem(c, propagationProblem(result.error));
        c.header("Cache-Control", "no-store");
        return c.json({ digests: result.value.map(toCollectionDigestDto) });
      },
    )
    .get("/collections/:collectionId/:derivativeId/:versionId", validate("param", DerivedMemoryParam), async (c) => {
      const param = c.req.valid("param");
      const result = await readCollectionMemory({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        collectionId: bare("collection", param.collectionId),
        derivativeId: bare("memoryDerivative", param.derivativeId),
        versionId: bare("memoryDerivativeVersion", param.versionId),
      });
      if (!result.ok) return problem(c, propagationProblem(result.error));
      return c.json({ items: result.value.map(toDerivedMemoryDto) });
    });
