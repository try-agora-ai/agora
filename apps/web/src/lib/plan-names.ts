import type { BillingOverviewResponse } from "@agora/contracts";

/** The name of each plan in the interface (ADR-0149); `internal` is the workspace the operator never set a plan for. */
export const PLAN_NAME: Record<BillingOverviewResponse["plan"], string> = {
  trial: "Trial",
  starter: "Starter",
  growth: "Growth",
  scale: "Scale",
  enterprise: "Enterprise",
  internal: "No plan",
};
