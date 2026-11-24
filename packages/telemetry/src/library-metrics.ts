import { type Counter, metrics, type UpDownCounter } from "@opentelemetry/api";
import {
  ATTR_AGORA_CONNECTION_PROVIDER,
  ATTR_AGORA_CONNECTION_RECONNECT_OUTCOME,
  ATTR_AGORA_LIBRARY_REMOVAL_OUTCOME,
  ATTR_AGORA_LIBRARY_REMOVAL_TARGET,
  ATTR_AGORA_LIBRARY_SERVICE,
  ATTR_AGORA_LIBRARY_UPLOAD_OUTCOME,
  METRIC_LIBRARY_CONNECTION_RECONNECT_COUNT,
  METRIC_LIBRARY_GRANT_ACTIVE,
  METRIC_LIBRARY_REMOVAL_COUNT,
  METRIC_LIBRARY_UNAVAILABLE_COUNT,
  METRIC_LIBRARY_UPLOAD_COUNT,
} from "./names.ts";

// #245: the metrics of the Library. The provider that exports them is registered by `startTelemetry`.

let activeGrants: UpDownCounter | undefined;
let uploads: Counter | undefined;
let reconnects: Counter | undefined;
let removals: Counter | undefined;
let unavailable: Counter | undefined;

/**
 * A grant given or revoked (#245) moves the count of active grants by one, without any attribute. Each process counts
 * what it changed since it started: the sum over the processes is the movement, and the absolute number per workspace
 * is in the log line of each change.
 */
export function recordGrantChange(change: "grant" | "revoke"): void {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  activeGrants ??= metrics.getMeter("@agora/telemetry").createUpDownCounter(METRIC_LIBRARY_GRANT_ACTIVE, {
    unit: "{grant}",
    description: "Access to Collections granted and not revoked",
  });
  activeGrants.add(change === "grant" ? 1 : -1);
}

/** What became of a file sent to the Library (#246): handed to the Connectors, or refused and why. */
export type LibraryUploadOutcome =
  | "accepted"
  | "forbidden"
  | "file_too_large"
  | "file_type_not_supported"
  // ADR-0159 (#1350): past the plan's limit of files kept.
  | "storage_limit_reached";

/** A file sent to the Library (#246), counted by its outcome only: no workspace, name nor size (ADR-0014). */
export function recordLibraryUpload(outcome: LibraryUploadOutcome): void {
  uploads ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_LIBRARY_UPLOAD_COUNT, {
    unit: "{file}",
    description: "Files sent to the Library, by outcome",
  });
  uploads.add(1, { [ATTR_AGORA_LIBRARY_UPLOAD_OUTCOME]: outcome });
}

/** #316: what an Owner removed from the Library, and what became of it: removed, or the code of why not. */
export type LibraryRemovalOutcome = "removed" | "forbidden" | "not_found" | "source_in_use" | "source_unavailable";

/** A removal of a file or a Connection (#316), counted by what it removed and its outcome only (ADR-0014). */
export function recordLibraryRemoval(target: "file" | "connection", outcome: LibraryRemovalOutcome): void {
  removals ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_LIBRARY_REMOVAL_COUNT, {
    unit: "{removal}",
    description: "Files and Connections an Owner removed from the Library, by target and outcome",
  });
  removals.add(1, { [ATTR_AGORA_LIBRARY_REMOVAL_TARGET]: target, [ATTR_AGORA_LIBRARY_REMOVAL_OUTCOME]: outcome });
}

/**
 * #652: the API answered that the Library is unavailable, because `service` was down; counted by the service only,
 * nothing of the request (ADR-0014). Its own type here: the telemetry does not import the domain.
 */
export function recordLibraryUnavailable(service: "core" | "connectors" | "credentials"): void {
  unavailable ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_LIBRARY_UNAVAILABLE_COUNT, {
    unit: "{request}",
    description: "Requests answered that the Library is unavailable, by the service that was down",
  });
  unavailable.add(1, { [ATTR_AGORA_LIBRARY_SERVICE]: service });
}

/** The outcome of a reconnection (#255): `reconnected`, or the code of why not. */
export type ConnectionReconnectOutcome =
  | "reconnected"
  | "oauth_state_invalid"
  | "oauth_denied"
  | "oauth_code_refused"
  | "provider_unavailable"
  | "forbidden"
  | "connection_not_found"
  | "reconnect_other_workspace";

/** A reconnection of a Connection (#255), counted by provider and outcome only. */
export function recordConnectionReconnect(
  provider: "notion" | "google_drive",
  outcome: ConnectionReconnectOutcome,
): void {
  reconnects ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_LIBRARY_CONNECTION_RECONNECT_COUNT, {
    unit: "{reconnection}",
    description: "Reconnections of a Connection whose credential stopped working, by provider and outcome",
  });
  reconnects.add(1, {
    [ATTR_AGORA_CONNECTION_PROVIDER]: provider,
    [ATTR_AGORA_CONNECTION_RECONNECT_OUTCOME]: outcome,
  });
}
