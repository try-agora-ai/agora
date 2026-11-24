import type { AttachmentKind } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { MessageAttachment } from "../../ports/message-attachments.ts";
import { canPostMessage } from "../policy/index.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";

// #709: a file sent with a message of a Room. Kept by the Connectors as it was sent, out of the Core and the Library's
// search; it goes with the message that names it, and opens for whoever reads the Room.

/** Founder's decision on #709: 10 MB a file. */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
/** #709 review: the longest name the Connectors keep. */
export const ATTACHMENT_MAX_NAME_LENGTH = 255;

// The type is told by the name, its last extension in any case: the browser's content type varies by system.
const KINDS = new Map<string | undefined, AttachmentKind>([
  ["png", "png"],
  ["jpg", "jpg"],
  ["jpeg", "jpg"],
  ["gif", "gif"],
  ["webp", "webp"],
  ["pdf", "pdf"],
  ["txt", "txt"],
  ["md", "md"],
  ["markdown", "md"],
  ["csv", "csv"],
  ["docx", "docx"],
  ["pptx", "pptx"],
  ["xlsx", "xlsx"],
]);

type UploadError =
  | RoomNotFound
  | { code: "not_a_member" }
  | { code: "room_archived" }
  | { code: "file_too_large" }
  | { code: "file_name_too_long" }
  | { code: "file_type_not_supported" }
  // ADR-0159 (#1350): the file would take the workspace past its plan's limit of files kept.
  | { code: "storage_limit_reached" };

/** Who may write in the Room sends a file to it, before the message that names it. */
export async function uploadAttachment(
  deps: Pick<Deps, "db" | "logger" | "messageAttachments">,
  auth: AuthContext,
  input: {
    roomId: string;
    name: string;
    content: Uint8Array<ArrayBuffer>;
    /**
     * ADR-0159 (#1350): whether the workspace's plan keeps `bytes` more of files; handed in by the billing module, which
     * imports this module's tables and is not imported back.
     */
    allowsStorage?: (bytes: number) => Promise<boolean>;
  },
): Promise<Result<MessageAttachment, UploadError>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  if (!canPostMessage(auth, access.value)) return err({ code: "not_a_member" });
  if (access.value.archived) return err({ code: "room_archived" });
  if (input.content.byteLength > ATTACHMENT_MAX_BYTES) return err({ code: "file_too_large" });
  if (input.name.length > ATTACHMENT_MAX_NAME_LENGTH) return err({ code: "file_name_too_long" });
  const kind = KINDS.get(/\.([^.]+)$/.exec(input.name.toLowerCase())?.[1]);
  if (kind === undefined) return err({ code: "file_type_not_supported" });
  if (input.allowsStorage !== undefined && !(await input.allowsStorage(input.content.byteLength))) {
    return err({ code: "storage_limit_reached" });
  }
  return ok(
    await deps.messageAttachments.storeAttachment({
      workspaceId: auth.workspaceId,
      roomId: input.roomId,
      name: input.name,
      kind,
      content: input.content,
      uploadedBy: auth.userId,
    }),
  );
}

/** An address that downloads a file of the Room, for whoever reads it. */
export async function openAttachment(
  deps: Pick<Deps, "db" | "logger" | "messageAttachments">,
  auth: AuthContext,
  input: { roomId: string; fileId: string },
): Promise<Result<string, RoomNotFound | { code: "attachment_not_found" }>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const url = await deps.messageAttachments.attachmentUrl(auth.workspaceId, input.roomId, input.fileId);
  return url === undefined ? err({ code: "attachment_not_found" }) : ok(url);
}
