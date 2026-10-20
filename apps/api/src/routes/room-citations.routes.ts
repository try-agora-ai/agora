import {
  CitationFileParam,
  CitationStatesQuery,
  type CitationStatesResponse,
  fromPublicId,
  RoomParam,
} from "@agora/contracts";
import { type Deps, listCitationStates, openCitedFile } from "@agora/domain";
import { Hono } from "hono";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { assertNever, NOT_FOUND } from "./rooms.problems.ts";

/**
 * The citations of the agents' replies: what they are now (#285), and the file sent that one points at (#250, item 5),
 * by a redirect to an address the Connectors give for a few minutes. Mounted only by `roomRoutes`, behind its session
 * and workspace check.
 */
export const roomCitationRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>()
    .get("/:roomId/citations", validate("param", RoomParam), validate("query", CitationStatesQuery), async (c) => {
      const result = await listCitationStates({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        // The schema already checked the prefix; the conversion cannot fail here.
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        seqs: c.req.valid("query").seqs,
      });
      if (!result.ok) {
        switch (result.error.code) {
          // Who may not read the Room learns no more than of a Room that does not exist.
          case "room_not_found":
            return problem(c, NOT_FOUND);
          default:
            return assertNever(result.error.code);
        }
      }
      const body: CitationStatesResponse = { messages: result.value };
      return c.json(body, 200);
    })
    .get("/:roomId/messages/:seq/citations/:number/file", validate("param", CitationFileParam), async (c) => {
      const param = c.req.valid("param");
      const result = await openCitedFile({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        // The schema already checked the prefix; the conversion cannot fail here.
        roomId: fromPublicId("room", param.roomId) ?? "",
        seq: param.seq,
        number: param.number,
      });
      if (!result.ok) {
        switch (result.error.code) {
          // Who may not read the Room learns no more than of a citation that does not exist.
          case "room_not_found":
          case "citation_not_found":
            return problem(c, NOT_FOUND);
          default:
            return assertNever(result.error);
        }
      }
      // The address is signed for minutes and names the file: no cache keeps it past them.
      c.header("cache-control", "no-store");
      return c.redirect(result.value.url, 302);
    });
