import { fromPublicId } from "@agora/contracts";
import { type Deps, findPersonPhoto } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { NOT_FOUND } from "./rooms.problems.ts";

/**
 * ADR-0137 (#1203): the people of the workspace. `GET /:userId/photo` serves the copy of a person's provider photo to
 * the people of their workspace; a person of another workspace, a malformed id or a person without a photo is 404 alike.
 * The browser keeps the photo but asks again each time it shows it (`no-cache`, with the version as the ETag): the
 * policy runs on every use, so someone who lost access stops seeing it, and an unchanged photo costs a 304.
 */
export const peopleRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("/:userId/photo", async (c) => {
      const userId = fromPublicId("user", c.req.param("userId"));
      const photo = userId === undefined ? undefined : await findPersonPhoto(deps, c.get("auth"), userId);
      if (!photo) return problem(c, NOT_FOUND);
      const caching = {
        // The person's own browser only, a shared cache would hand it to someone outside the workspace; and checked again
        // before each use, so the policy above decides every time (ADR-0137).
        "cache-control": "private, no-cache",
        etag: `"${photo.version}"`,
      };
      if (c.req.header("if-none-match") === caching.etag) return c.body(null, 304, caching);
      return c.body(photo.content.slice().buffer, 200, {
        ...caching,
        "content-type": photo.mediaType,
        // Only the media types read from the bytes are stored; the browser does not guess another (no SVG script).
        "x-content-type-options": "nosniff",
      });
    });
