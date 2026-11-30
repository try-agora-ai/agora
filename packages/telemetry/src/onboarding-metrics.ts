import { type Counter, type Histogram, metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_LIFECYCLE_EMAIL_KIND,
  ATTR_AGORA_LIFECYCLE_EMAIL_OUTCOME,
  ATTR_AGORA_ONBOARDING_STEP,
  ATTR_AGORA_ONBOARDING_STEP_OUTCOME,
  METRIC_ONBOARDING_ACTIVATED,
  METRIC_ONBOARDING_FIRST_VALUE,
  METRIC_ONBOARDING_LIFECYCLE_EMAIL_COUNT,
  METRIC_ONBOARDING_STEP_COUNT,
} from "./names.ts";

type LifecycleEmailKind =
  | "welcome"
  | "first_task_nudge"
  | "invite_nudge"
  | "trial_ending_5_days"
  | "trial_ending_1_day"
  | "trial_ended";

let emails: Counter | undefined;
let firstValue: Histogram | undefined;
let activated: Counter | undefined;
let steps: Counter | undefined;

// From the global provider: the one `startTelemetry` registers, or one that records nothing.
const meter = () => metrics.getMeter("@agora/telemetry");

/** #1414 (ADR-0174): a lifecycle email to one Owner, by its kind and what came of it. Never the address or the text. */
export function recordLifecycleEmail(kind: LifecycleEmailKind, outcome: "sent" | "not_sent" | "failed"): void {
  emails ??= meter().createCounter(METRIC_ONBOARDING_LIFECYCLE_EMAIL_COUNT, {
    unit: "{email}",
    description: "Lifecycle emails to the Owners of new workspaces, by kind and outcome",
  });
  emails.add(1, { [ATTR_AGORA_LIFECYCLE_EMAIL_KIND]: kind, [ATTR_AGORA_LIFECYCLE_EMAIL_OUTCOME]: outcome });
}

/** #1414 (ADR-0174): a workspace's first value, once, with the seconds from its creation to the first answer. */
export function recordOnboardingFirstValue(seconds: number): void {
  firstValue ??= meter().createHistogram(METRIC_ONBOARDING_FIRST_VALUE, {
    unit: "s",
    description: "Time from a workspace's creation to the first answer to a Run a person asked for, once each",
    // The goal is a median under 10 minutes; the tail reaches the days of the Trial.
    advice: {
      explicitBucketBoundaries: [60, 120, 300, 600, 900, 1800, 3600, 4 * 3600, 86_400, 3 * 86_400, 7 * 86_400],
    },
  });
  firstValue.record(seconds);
}

/** #1414 (ADR-0174): a workspace activated, once. */
export function recordOnboardingActivated(): void {
  activated ??= meter().createCounter(METRIC_ONBOARDING_ACTIVATED, {
    unit: "{workspace}",
    description: "Workspaces activated within their first 7 days, once each",
  });
  activated.add(1);
}

/** #1412 (ADR-0172): a step of the first run left by its Owner, done or skipped. Never what the Owner wrote. */
export function recordOnboardingStep(
  step: "company" | "team" | "knowledge" | "invite" | "plan",
  outcome: "done" | "skipped",
): void {
  steps ??= meter().createCounter(METRIC_ONBOARDING_STEP_COUNT, {
    unit: "{step}",
    description: "Steps of a new workspace's first run, by step and whether the Owner did or skipped it",
  });
  steps.add(1, { [ATTR_AGORA_ONBOARDING_STEP]: step, [ATTR_AGORA_ONBOARDING_STEP_OUTCOME]: outcome });
}
