import { type Deps, errorFields, ServiceUnavailableError } from "@agora/domain";
import { recordLibraryUnavailable } from "@agora/telemetry";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import { secureHeaders } from "hono/secure-headers";
import { factory } from "./http/factory.ts";
import { requireAppOrigin } from "./http/middlewares/origin-check.ts";
import { requestContext } from "./http/middlewares/request-context.ts";
import { clientErrorProblem, problem } from "./http/problem.ts";
import { agentRoutes } from "./routes/agents.routes.ts";
import { approvalRuleRoutes } from "./routes/approval-rules.routes.ts";
import { pushRoutes, searchRoutes, waitingRoutes } from "./routes/attention.routes.ts";
import { authRoutes } from "./routes/auth.routes.ts";
import { billingRoutes } from "./routes/billing.routes.ts";
import { calendarInviteRoutes } from "./routes/calendar-invites.routes.ts";
import { callBridgeRoutes } from "./routes/call-bridge.routes.ts";
import { callMediaWebhookRoutes } from "./routes/call-media-webhooks.routes.ts";
import { collectionRoutes } from "./routes/collections.routes.ts";
import { connectorsIndexingRoutes } from "./routes/connectors-indexing.routes.ts";
import { conversationRoutes } from "./routes/conversations.routes.ts";
import { directMessageRoutes } from "./routes/direct-messages.routes.ts";
import { exampleRoutes } from "./routes/example.routes.ts";
import { feedbackRoutes } from "./routes/feedback.routes.ts";
import { governanceRoutes } from "./routes/governance.routes.ts";
import { groupRoutes } from "./routes/groups.routes.ts";
import { healthRoutes } from "./routes/health.routes.ts";
import { inviteRoutes } from "./routes/invites.routes.ts";
import { libraryRoutes } from "./routes/library.routes.ts";
import { meRoutes } from "./routes/me.routes.ts";
import { meetingGatewayRoutes } from "./routes/meeting-gateway.routes.ts";
import { memberRoutes } from "./routes/members.routes.ts";
import { memoryPropagationRoutes } from "./routes/memory-propagation.routes.ts";
import { modelRoutes } from "./routes/models.routes.ts";
import { onboardingRoutes, teamTemplateRoutes } from "./routes/onboarding.routes.ts";
import { ownToolRoutes } from "./routes/own-tools.routes.ts";
import { paymentWebhookRoutes } from "./routes/payment-webhooks.routes.ts";
import { peopleRoutes } from "./routes/people.routes.ts";
import { defaultRealtimeOptions, type RealtimeOptions, realtimeRoutes } from "./routes/realtime.routes.ts";
import { roomRoutes } from "./routes/rooms.routes.ts";
import { routineHookRoutes, routineRoutes } from "./routes/routines.routes.ts";
import { runRoutes } from "./routes/runs.routes.ts";
import { securityRoutes } from "./routes/security.routes.ts";
import { skillRoutes } from "./routes/skills.routes.ts";
import { toolRequestRoutes } from "./routes/tool-requests.routes.ts";
import { toolRoutes } from "./routes/tools.routes.ts";
import { usageRoutes } from "./routes/usage.routes.ts";
import { workspaceRoomMemoryRoutes } from "./routes/workspace-room-memory.routes.ts";
import { workspaceRoutes } from "./routes/workspaces.routes.ts";

/**
 * Builds the API. Routes stay chained: the client type (`AppType`) comes from the chain,
 * and a route registered outside it disappears from the web's typed client.
 */
export function createApp(deps: Deps, options: { fullErrorStack?: boolean; realtime?: Partial<RealtimeOptions> } = {}) {
  return (
    factory
      .createApp()
      .use(
        secureHeaders({
          // Enable HSTS only once a TLS deployment exists (#32).
          strictTransportSecurity: false,
          xFrameOptions: "DENY",
          referrerPolicy: "strict-origin-when-cross-origin",
        }),
      )
      .use(requestContext(deps))
      .use(requireAppOrigin(deps))
      .notFound((c) => problem(c, { status: 404, code: "not_found", title: "Not found" }))
      .onError((error, c) => {
        if (error instanceof HTTPException && error.status >= 400 && error.status < 500) {
          return problem(c, clientErrorProblem(error.status));
        }
        const path = routePath(c, -1);
        // #652: a service of the Library down is infrastructure out, not a bug: the web says the Library is unavailable
        // and offers to try again. Which service goes to the log and the metric, never to the person.
        if (error instanceof ServiceUnavailableError) {
          recordLibraryUnavailable(error.service);
          c.get("logger").warn("library service unavailable", { service: error.service, reason: error.message, path });
          return problem(c, {
            status: 503,
            code: "library_unavailable",
            title: "Library unavailable",
            detail: "The Library is unavailable right now. Try again in a moment.",
          });
        }
        c.get("logger").error("unhandled error", {
          ...errorFields(error, options),
          path: path === "/*" ? "unmatched" : path,
        });
        return problem(c, { status: 500, code: "internal_error", title: "Internal server error" });
      })
      .route("/health", healthRoutes(deps))
      .route("/internal/call-media", callMediaWebhookRoutes(deps))
      .route("/internal/call-bridge", callBridgeRoutes(deps))
      .route("/internal/meeting-gateway", meetingGatewayRoutes(deps))
      .route("/internal/calendar", calendarInviteRoutes(deps))
      .route("/internal/connectors", connectorsIndexingRoutes(deps))
      // ADR-0150: the payment provider's webhooks, which carry no session.
      .route("/internal/payments", paymentWebhookRoutes(deps))
      .route("/example", exampleRoutes(deps))
      .route("/auth", authRoutes(deps))
      // #624: before "/me", whose sub-app answers only its own paths.
      .route("/me/tools", ownToolRoutes(deps))
      .route("/me", meRoutes(deps))
      .route("/feedback", feedbackRoutes(deps))
      .route("/workspaces", workspaceRoutes(deps))
      .route("/rooms", roomRoutes(deps))
      .route("/conversations", conversationRoutes(deps))
      .route("/direct-messages", directMessageRoutes(deps))
      .route("/realtime", realtimeRoutes(deps, { ...defaultRealtimeOptions, ...options.realtime }))
      .route("/members", memberRoutes(deps))
      .route("/people", peopleRoutes(deps))
      .route("/governance", governanceRoutes(deps))
      .route("/onboarding", onboardingRoutes(deps))
      .route("/team-templates", teamTemplateRoutes(deps))
      .route("/memory-propagation", memoryPropagationRoutes(deps))
      .route("/room-memory", workspaceRoomMemoryRoutes(deps))
      .route("/security", securityRoutes(deps))
      .route("/groups", groupRoutes(deps))
      .route("/invites", inviteRoutes(deps))
      .route("/agents", agentRoutes(deps))
      .route("/collections", collectionRoutes(deps))
      .route("/library/tools", toolRoutes(deps))
      .route("/library/skills", skillRoutes(deps))
      .route("/library", libraryRoutes(deps))
      .route("/runs", runRoutes(deps))
      .route("/approval-rules", approvalRuleRoutes(deps))
      .route("/tool-requests", toolRequestRoutes(deps))
      .route("/models", modelRoutes(deps))
      .route("/usage", usageRoutes(deps))
      .route("/billing", billingRoutes(deps))
      // ADR-0123: the Routines, and their webhooks, which carry no session.
      .route("/routines", routineRoutes(deps))
      .route("/hooks/routines", routineHookRoutes(deps))
      .route("/search", searchRoutes(deps))
      .route("/waiting", waitingRoutes(deps))
      .route("/push", pushRoutes(deps))
  );
}

export type AppType = ReturnType<typeof createApp>;
