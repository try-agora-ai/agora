import { type Counter, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_ROOM_ATTACHMENT_UPLOAD_OUTCOME, METRIC_ROOM_ATTACHMENT_UPLOAD_COUNT } from "./names.ts";

// #709: the use of the composer's attachment, counted without content. The provider is registered by `startTelemetry`.

let uploads: Counter | undefined;

/** What became of a file sent with a message: kept, or refused and why. */
export type AttachmentUploadOutcome =
  | "accepted"
  | "room_not_found"
  | "not_a_member"
  | "room_archived"
  | "file_too_large"
  | "file_name_too_long"
  | "file_type_not_supported"
  // ADR-0159 (#1350): past the plan's limit of files kept.
  | "storage_limit_reached";

/** A file sent with a message, counted by its outcome only: no workspace, Room, name nor size (ADR-0014). */
export function recordAttachmentUpload(outcome: AttachmentUploadOutcome): void {
  uploads ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_ROOM_ATTACHMENT_UPLOAD_COUNT, {
    unit: "{file}",
    description: "Files sent with the Rooms' messages, by outcome",
  });
  uploads.add(1, { [ATTR_AGORA_ROOM_ATTACHMENT_UPLOAD_OUTCOME]: outcome });
}
