import {
  ModelSettingsBody,
  type ModelSettingsResponse,
  type ModelSubscriptionDeviceCode,
  type ModelSubscriptionPoll,
  type ModelSubscriptionResponse,
} from "@agora/contracts";
import {
  connectModelSubscription,
  type Deps,
  disconnectModelSubscription,
  getModelSettings,
  getModelSubscription,
  type ModelSubscriptionView,
  pollModelSubscription,
  saveModelSettings,
} from "@agora/domain";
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

// #1166: whoever may not manage the subscription, or a workspace without the feature, finds no such section.
const subscriptionNotFound = (c: Context) =>
  problem(c, { status: 404, code: "not_found", title: "Not found", detail: "There is no such subscription." });

const vaultUnavailable = (c: Context) =>
  problem(c, {
    status: 503,
    code: "provider_unavailable",
    title: "The sign-in is unavailable",
    detail: "The subscription's sign-in could not be reached. Try again in a moment.",
  });

function toSubscriptionDto(view: ModelSubscriptionView): ModelSubscriptionResponse {
  if (view.state !== "connected") return { provider: view.provider, state: view.state };
  return {
    provider: view.provider,
    state: view.state,
    account: { id: view.account.id, email: view.account.email },
    connectedAt: view.connectedAt.toISOString(),
    valid: view.valid,
  };
}

const SUBSCRIPTION = "/subscriptions/openai-codex";

export const modelRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("", async (c) => {
      const result = await getModelSettings(deps, c.get("auth"));
      if (!result.ok) return ownersOnly(c);
      const body: ModelSettingsResponse = result.value;
      return c.json(body, 200);
    })
    .put("", validate("json", ModelSettingsBody), async (c) => {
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
            detail: "Choose a default model that is on.",
          });
      }
    })
    .get(SUBSCRIPTION, async (c) => {
      const result = await getModelSubscription(deps, c.get("auth"));
      if (!result.ok) return result.error.code === "not_found" ? subscriptionNotFound(c) : vaultUnavailable(c);
      return c.json(toSubscriptionDto(result.value), 200);
    })
    .post(`${SUBSCRIPTION}/connect`, async (c) => {
      const result = await connectModelSubscription(deps, c.get("auth"));
      if (result.ok) {
        const { verificationUri, userCode, intervalSeconds, expiresAt } = result.value;
        const body: ModelSubscriptionDeviceCode = {
          verificationUri,
          userCode,
          intervalSeconds,
          expiresAt: expiresAt.toISOString(),
        };
        return c.json(body, 201);
      }
      switch (result.error.code) {
        case "not_found":
          return subscriptionNotFound(c);
        case "provider_unavailable":
          return vaultUnavailable(c);
        case "subscription_already_connected":
          return problem(c, {
            status: 409,
            code: "subscription_already_connected",
            title: "The subscription is connected",
            detail: "Disconnect it before connecting another account.",
          });
      }
    })
    .post(`${SUBSCRIPTION}/poll`, async (c) => {
      const result = await pollModelSubscription(deps, c.get("auth"));
      if (result.ok) {
        const answer = result.value;
        const body: ModelSubscriptionPoll =
          answer.status === "connected"
            ? { status: "connected", subscription: toSubscriptionDto(answer.subscription) }
            : { status: answer.status };
        return c.json(body, 200);
      }
      switch (result.error.code) {
        case "not_found":
          return subscriptionNotFound(c);
        case "provider_unavailable":
          return vaultUnavailable(c);
        case "subscription_not_connecting":
          return problem(c, {
            status: 409,
            code: "subscription_not_connecting",
            title: "No sign-in is waiting",
            detail: "Connect the subscription to start one.",
          });
      }
    })
    .delete(SUBSCRIPTION, async (c) => {
      const result = await disconnectModelSubscription(deps, c.get("auth"));
      if (result.ok) return c.body(null, 204);
      switch (result.error.code) {
        case "not_found":
          return subscriptionNotFound(c);
        case "provider_unavailable":
          return vaultUnavailable(c);
      }
    });
