import { metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_CREDENTIAL_REFRESH_RESULT,
  ATTR_GEN_AI_PROVIDER_NAME,
  METRIC_SUBSCRIPTION_REFRESHES,
} from "./names.ts";

export function recordSubscriptionRefresh(provider: string, result: "ok" | "error"): void {
  metrics
    .getMeter("@agora/telemetry")
    .createCounter(METRIC_SUBSCRIPTION_REFRESHES, { unit: "{refresh}" })
    .add(1, {
      [ATTR_GEN_AI_PROVIDER_NAME]: provider,
      [ATTR_AGORA_CREDENTIAL_REFRESH_RESULT]: result,
    });
}
