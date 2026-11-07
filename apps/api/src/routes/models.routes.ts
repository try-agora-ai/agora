import { ModelSettingsBody, type ModelSettingsResponse } from "@agora/contracts";
import { type Deps, getModelSettings, saveModelSettings } from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

// #950: Manage → Models. The ids are the providers' own, as the agent form and `agent_version.model` have them.

// The person is in the workspace and reaches Manage's address: 403, as Runs answers (#22).
const ownersOnly = (c: Context) =>
  problem(c, {
    status: 403,
    code: "forbidden",
    title: "Forbidden",
    detail: "Only workspace Owners choose the models of the workspace.",
  });

export const modelRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("/", async (c) => {
      const result = await getModelSettings(deps, c.get("auth"));
      if (!result.ok) return ownersOnly(c);
      const body: ModelSettingsResponse = result.value;
      return c.json(body, 200);
    })
    .put("/", validate("json", ModelSettingsBody), async (c) => {
      const result = await saveModelSettings(deps, c.get("auth"), c.req.valid("json"));
      if (result.ok) {
        const body: ModelSettingsResponse = result.value;
        return c.json(body, 200);
      }
      switch (result.error.code) {
        case "forbidden":
          return ownersOnly(c);
        case "model_not_supported":
          return problem(c, {
            status: 400,
            code: "model_not_supported",
            title: "The model is not available",
            detail: "Choose providers and models of the list.",
          });
        case "default_model_not_allowed":
          return problem(c, {
            status: 400,
            code: "default_model_not_allowed",
            title: "The default model is switched off",
            detail: "defaultModelId: Choose a model that is on.",
          });
      }
    });
