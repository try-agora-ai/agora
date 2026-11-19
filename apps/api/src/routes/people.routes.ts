import { fromPublicId } from "@agora/contracts";
import { type Deps, findPersonPhoto } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { NOT_FOUND } from "./rooms.problems.ts";

/**
 * ADR-0137 (#1203): the people of the workspace. `GET /:userId/photo` serves the copy of a person's provider photo to
 * the people of their workspace; a person of another workspace, a malformed id or a person without a photo is 404 alike.
 * The web puts the photo's version in the address (`?v=`), so a day in the browser's own cache never shows a stale one.
 */
export const peopleRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("/:userId/photo", async (c) => {
      const userId = fromPublicId("user", c.req.param("userId"));
      const photo = userId === undefined ? undefined : await findPersonPhoto(deps, c.get("auth"), userId);
      if (!photo) return problem(c, NOT_FOUND);
      return c.body(photo.content.slice().buffer, 200, {
        "content-type": photo.mediaType,
        // Only the media types read from the bytes are stored; the browser does not guess another (no SVG script).
        "x-content-type-options": "nosniff",
        // The person's own browser only: a shared cache would hand it to someone outside the workspace.
        "cache-control": "private, max-age=86400",
      });
    });
