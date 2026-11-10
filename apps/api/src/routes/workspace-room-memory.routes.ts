import { RoomMemorySettingsBody } from "@agora/contracts";
import { type Deps, getWorkspaceRoomMemory, setWorkspaceRoomMemory } from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const forbidden = (c: Context) =>
  problem(c, { status: 403, code: "forbidden", title: "Only Owners can manage workspace Room memory" });

export const workspaceRoomMemoryRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("/settings", async (c) => {
      const result = await getWorkspaceRoomMemory(deps, c.get("auth"));
      if (!result.ok) return forbidden(c);
      return c.json(result.value);
    })
    .put("/settings", validate("json", RoomMemorySettingsBody), async (c) => {
      const result = await setWorkspaceRoomMemory(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        c.req.valid("json"),
      );
      if (!result.ok) return forbidden(c);
      return c.json(result.value);
    });
