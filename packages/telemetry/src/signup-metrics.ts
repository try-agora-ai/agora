import { type Counter, metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_SIGNUP_PATH,
  ATTR_AGORA_SIGNUP_REFUSAL_REASON,
  METRIC_SIGNUP_COUNT,
  METRIC_SIGNUP_REFUSAL_COUNT,
} from "./names.ts";

let signUps: Counter | undefined;
let refusals: Counter | undefined;

type SignUpRefusalReason =
  | "signup_invite_required"
  | "signup_invite_expired"
  | "signup_invite_revoked"
  | "email_unverified"
  | "workspace_invite_pending"
  | "trial_already_used"
  | "rate_limited"
  | "budget_exhausted";

/** Counts a person who got a workspace at sign-up (#1413), by path. Nothing else: not the address nor the person. */
export function recordSignUp(path: "new" | "invite"): void {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  signUps ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_SIGNUP_COUNT, {
    unit: "{person}",
    description: "People who got a workspace at sign-up, by path",
  });
  signUps.add(1, { [ATTR_AGORA_SIGNUP_PATH]: path });
}

/** Counts a workspace creation refused at sign-up (#1413), by the code of the refusal. Nothing else (ADR-0014). */
export function recordSignUpRefusal(reason: SignUpRefusalReason): void {
  refusals ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_SIGNUP_REFUSAL_COUNT, {
    unit: "{refusal}",
    description: "Workspace creations refused at sign-up, by reason",
  });
  refusals.add(1, { [ATTR_AGORA_SIGNUP_REFUSAL_REASON]: reason });
}
