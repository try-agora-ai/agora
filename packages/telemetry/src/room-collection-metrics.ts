import { type Counter, metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_ROOM_COLLECTION_CHANGE,
  ATTR_AGORA_ROOM_COLLECTION_RESULT,
  METRIC_LIBRARY_ROOM_COLLECTION_CHANGE,
} from "./names.ts";

let changes: Counter | undefined;

/**
 * Counts a link or an unlink of a Collection to a Room (#248) by its result: `ok`, `resent` for a resend the
 * idempotency absorbed, or the code of the refusal. The provider that exports it is registered by `startTelemetry`.
 */
export function recordRoomCollectionChange(change: "link" | "unlink", result: string): void {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  changes ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_LIBRARY_ROOM_COLLECTION_CHANGE, {
    unit: "{change}",
    description: "Collections linked to Rooms and unlinked from them, by result",
  });
  changes.add(1, { [ATTR_AGORA_ROOM_COLLECTION_CHANGE]: change, [ATTR_AGORA_ROOM_COLLECTION_RESULT]: result });
}
