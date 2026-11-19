import { type Counter, metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_PROFILE_PHOTO_PROVIDER,
  ATTR_AGORA_PROFILE_PHOTO_RESULT,
  METRIC_PROFILE_PHOTO_FETCHED,
} from "./names.ts";

// ADR-0137: how often the login keeps the provider's photo, finds none or fails to fetch it, counted without people.

let fetched: Counter | undefined;

/** A profile photo fetched at a login, by provider and result: no person, photo nor address (ADR-0014). */
export function recordProfilePhoto(provider: "google" | "microsoft", result: "stored" | "none" | "failed"): void {
  fetched ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_PROFILE_PHOTO_FETCHED, {
    unit: "{photo}",
    description: "Profile photos fetched from the provider at a login, by provider and result",
  });
  fetched.add(1, { [ATTR_AGORA_PROFILE_PHOTO_PROVIDER]: provider, [ATTR_AGORA_PROFILE_PHOTO_RESULT]: result });
}
